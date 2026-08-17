/**
 * dsh-updater — one-click DSH self-updater (host-only engine + loopback API).
 *
 * Gives the DSH Web GUI a real in-UI upgrade path for development checkouts:
 *   - a browser settings tab (Settings → Plugins → 更新) with buttons
 *     "检查更新" and "确认并一键升级";
 *   - loopback HTTP routes under /dsh-update (status / check / start / poll);
 *   - an optional agent tool `dsh_update` (status / check / start / poll).
 *
 * Pipeline (idempotent; a failing step stops before the next):
 *   0. git config --global http.sslBackend openssl   (kills schannel SEC_E_NO_CREDENTIALS)
 *   1. git pull --ff-only                             (the DSH checkout)
 *   2. pnpm install
 *   3. npm run build                                  (host libs + client libs + web bundle)
 *
 * The plugin never restarts the running dsh web itself — after a successful
 * update the user must restart dsh web so the rebuilt artifacts take effect.
 *
 * Repo path resolution (per install): entry `config.repo` → env DSH_UPDATER_REPO
 * → default D:\dsh. Other users override it in their own cordis.patch.yml:
 *   - id: dsh-updater
 *     config:
 *       repo: C:\path\to\checkout
 *
 * Depends only on Node builtins (no @deepseek-ai/* runtime imports), mirroring
 * the dsh-plugin-console host half so module resolution can never break.
 */

import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const name = 'dsh-updater'
export const inject = ['webServer', 'tools']

const DEFAULT_REPO = 'D:\\dsh'
const ROUTE_PREFIX = '/dsh-update'
const MAX_LOG = 120000
const MAX_LINES = 400
const TAIL_LINES = 40

/** Set in apply() from entry config / env; read lazily by handlers. */
let resolvedRepo = DEFAULT_REPO
/** User-specified path on a call wins over the configured repo. */
function repoOf(explicit) {
  return typeof explicit === 'string' && explicit.trim() !== '' ? explicit.trim() : resolvedRepo
}

let activeJob = null

const nowIso = () => new Date().toISOString()

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

/** git helper: run `git -C repo <args...>`, resolve {ok, stdout, message}. */
async function git(repo, args, timeoutMs = 15000) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repo, ...args], { timeout: timeoutMs, windowsHide: true })
    return { ok: true, stdout: String(stdout) }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message.split('\n')[0] : String(error),
    }
  }
}

/** Ensure git uses the openssl TLS backend (idempotent; kills SEC_E_NO_CREDENTIALS). */
async function ensureSslBackend() {
  const current = await git('', ['config', '--global', '--get', 'http.sslBackend'], 8000)
  if (!current.ok || String(current.stdout).trim().toLowerCase() !== 'openssl') {
    await git('', ['config', '--global', 'http.sslBackend', 'openssl'], 8000)
  }
}

/** Current checkout version (git describe --tags --always), '' when not a checkout. */
async function repoVersion(repo) {
  const result = await git(repo, ['describe', '--tags', '--always'], 8000)
  return result.ok ? result.stdout.trim() : ''
}

/** Check for a newer remote without touching the worktree: fetch + compare. */
async function checkForUpdates(repo) {
  const out = {
    repo,
    fetchOk: false,
    fetchError: null,
    local: '',
    remote: null,
    branch: null,
    behind: null,
    ahead: null,
    updateAvailable: false,
  }
  out.local = await repoVersion(repo)
  const branchResult = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], 8000)
  if (!branchResult.ok) {
    out.fetchError = 'not a git checkout / cannot read branch'
    return out
  }
  out.branch = branchResult.stdout.trim()
  if (out.branch === '') {
    out.fetchError = 'empty branch name'
    return out
  }
  await ensureSslBackend()
  const fetchResult = await git(repo, ['fetch', 'origin'], 120000)
  out.fetchOk = fetchResult.ok
  out.fetchError = fetchResult.ok ? null : (fetchResult.message || 'git fetch failed')
  if (out.fetchOk) {
    const upstream = `origin/${out.branch}`
    const [behind, ahead, remote] = await Promise.all([
      git(repo, ['rev-list', '--count', `HEAD..${upstream}`], 8000),
      git(repo, ['rev-list', '--count', `${upstream}..HEAD`], 8000),
      git(repo, ['describe', '--tags', '--always', upstream], 8000),
    ])
    out.behind = behind.ok ? Number.parseInt(behind.stdout.trim(), 10) : null
    out.ahead = ahead.ok ? Number.parseInt(ahead.stdout.trim(), 10) : null
    out.remote = remote.ok ? remote.stdout.trim() : null
    out.updateAvailable = out.behind !== null && out.behind > 0
  }
  return out
}

function appendLog(job, text) {
  job.log += text
  if (job.log.length > MAX_LOG) job.log = job.log.slice(-MAX_LOG)
  for (const line of String(text).split('\n')) {
    const trimmed = line.trim()
    if (trimmed !== '') {
      job.lines.push(trimmed)
      if (job.lines.length > MAX_LINES) job.lines.splice(0, job.lines.length - MAX_LINES)
    }
  }
}

/** Run one long command in the checkout, streaming its output into the job log. */
function runStep(job, label, command, args) {
  return new Promise((resolve) => {
    job.steps.push({ label, startedAt: nowIso(), status: 'running' })
    appendLog(job, `\n===== ${label} =====\n`)
    const child = spawn(command, args, {
      cwd: job.repo,
      env: process.env,
      shell: process.platform === 'win32',
      windowsHide: true,
    })
    const capture = (chunk) => appendLog(job, chunk.toString())
    child.stdout?.on('data', capture)
    child.stderr?.on('data', capture)
    child.on('error', (error) => {
      appendLog(job, `\n[error] failed to spawn ${command}: ${error.message}\n`)
      const step = job.steps[job.steps.length - 1]
      step.status = 'failed'
      resolve({ ok: false, exitCode: -1 })
    })
    child.on('close', (code) => {
      const step = job.steps[job.steps.length - 1]
      step.status = code === 0 ? 'done' : 'failed'
      step.exitCode = code
      appendLog(job, `\n[${label}] exit=${String(code)}\n`)
      resolve({ ok: code === 0, exitCode: code })
    })
  })
}

function finishJob(job, ok, exitCode) {
  job.done = true
  job.ok = ok
  job.exitCode = exitCode
  if (ok) {
    void repoVersion(job.repo).then((v) => { job.after = v || null }).catch(() => {})
  }
}

async function runPipeline(job) {
  try {
    await ensureSslBackend()
    const pull = await runStep(job, 'git pull --ff-only', 'git', ['pull', '--ff-only'])
    if (!pull.ok) return finishJob(job, false, pull.exitCode)

    const install = await runStep(job, 'pnpm install', 'pnpm', ['install'])
    if (!install.ok) return finishJob(job, false, install.exitCode)

    const build = await runStep(job, 'npm run build', 'npm', ['run', 'build'])
    if (!build.ok) return finishJob(job, false, build.exitCode)

    finishJob(job, true, 0)
  } catch (error) {
    appendLog(job, `\n[fatal] ${error instanceof Error ? error.message : String(error)}\n`)
    finishJob(job, false, -1)
  }
}

function startUpdate({ repo }) {
  if (activeJob !== null && !activeJob.done) {
    return { started: false, reason: 'an update is already running — poll it before starting another', job: jobView(activeJob, true) }
  }
  const job = {
    id: `up-${Date.now().toString(36)}`,
    repo,
    before: null,
    after: null,
    log: '',
    lines: [],
    steps: [],
    startedAt: nowIso(),
    done: false,
    ok: false,
    exitCode: null,
  }
  activeJob = job
  void repoVersion(repo).then((v) => { job.before = v || null }).catch(() => {})
  void runPipeline(job)
  return {
    started: true,
    jobId: job.id,
    repo,
    message: 'update started; poll for progress',
    job: jobView(job, true),
  }
}

function jobView(job, withLog) {
  const view = {
    jobId: job.id,
    repo: job.repo,
    before: job.before,
    version: job.after,
    currentStep: job.steps[job.steps.length - 1]?.label ?? null,
    status: job.done ? (job.ok ? 'done' : 'failed') : 'running',
    ok: job.done ? job.ok : null,
    exitCode: job.done ? job.exitCode : null,
    steps: job.steps.map((s) => ({ label: s.label, status: s.status, exitCode: s.exitCode })),
  }
  if (withLog) view.tail = job.lines.slice(-TAIL_LINES)
  return view
}

/* ---------------- agent tool (optional in-chat driving) ---------------- */

const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'check', 'start', 'poll'],
      description:
        'status: report the checkout path and its current version. check: git-fetch the origin and report how far behind/ahead the local checkout is (no worktree change). '
        + 'start: run git pull --ff-only, then pnpm install, then npm run build. poll: read progress/output of a running update by jobId.',
    },
    repo: {
      type: 'string',
      description: 'Optional checkout directory; defaults to the configured one (entry config.repo, else DSH_UPDATER_REPO env, else D:\\dsh).',
    },
    confirm: {
      type: 'boolean',
      description:
        'REQUIRED true for action=start. Only set it to true after the USER EXPLICITLY approves an update right now — '
        + 'pulling + reinstalling + rebuilding the running checkout is a heavy operation. Never start without explicit user consent.',
    },
    jobId: {
      type: 'string',
      description: 'The jobId returned by action=start; required for action=poll.',
    },
  },
  required: ['action'],
}

async function toolExecute(args) {
  if (args.action === 'status') {
    const repo = repoOf(args.repo)
    const version = await repoVersion(repo)
    const running = activeJob !== null && !activeJob.done
    return {
      action: 'status',
      repo,
      version,
      updating: running,
      activeJob: running ? jobView(activeJob, true) : null,
      note: 'If the user wants to know whether an update is available, call action=check; if they approve an update, call action=start with confirm=true.',
    }
  }
  if (args.action === 'check') {
    return { action: 'check', ...(await checkForUpdates(repoOf(args.repo))) }
  }
  if (args.action === 'start') {
    if (args.confirm !== true) {
      return { action: 'start', started: false, reason: 'confirm=true is required — only start after the user explicitly approves an update.' }
    }
    return { action: 'start', ...startUpdate({ repo: repoOf(args.repo) }) }
  }
  if (args.action === 'poll') {
    if (activeJob === null || activeJob.id !== args.jobId) {
      return { action: 'poll', found: false, jobId: args.jobId ?? null, reason: 'job not found (finished jobs may have been superseded)' }
    }
    return { action: 'poll', found: true, job: jobView(activeJob, true) }
  }
  throw new Error(`unknown action ${String(args.action)}`)
}

function toolRender(_args, value) {
  const summary = []
  if (value.action === 'status') {
    summary.push(`repo: ${value.repo}`)
    summary.push(`version: ${value.version || '(not a readable git checkout)'}`)
    summary.push(`updating: ${String(value.updating)}`)
    if (value.activeJob) summary.push(`running step: ${value.activeJob.currentStep}`)
  } else if (value.action === 'check') {
    summary.push(`repo: ${value.repo}`)
    summary.push(`local: ${value.local || '(unknown)'} | remote: ${value.remote || 'unknown'}`)
    if (value.fetchOk) summary.push(`behind: ${String(value.behind)} | ahead: ${String(value.ahead)} | updateAvailable: ${String(value.updateAvailable)}`)
    else summary.push(`fetch failed: ${value.fetchError || 'unknown'}`)
  } else if (value.action === 'start') {
    summary.push(value.started ? `update started (job ${value.jobId}) in ${value.repo}` : `not started: ${value.reason}`)
  } else if (value.action === 'poll') {
    if (!value.found) summary.push(`job not found: ${value.reason}`)
    else summary.push(`status: ${value.job.status} | step: ${value.job.currentStep} | exit: ${String(value.job.exitCode)}${value.job.version ? ` | version: ${value.job.version}` : ''}`)
  } else {
    summary.push(JSON.stringify(value))
  }
  const tail = value.job?.tail ?? value.activeJob?.tail
  const text = [...summary, ...(Array.isArray(tail) && tail.length ? ['', ...tail] : [])].join('\n')
  return [{ type: 'text', text }]
}

/* ---------------- loopback HTTP routes (browser button engine) ---------------- */

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}

function sendError(res, status, text) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
  res.end(String(text))
}

async function handleHttp(req, res) {
  const url = new URL(req.url ?? '/', 'http://x')
  const pathname = url.pathname
  const method = req.method ?? 'GET'

  if (method === 'GET' && pathname === `${ROUTE_PREFIX}/status`) {
    const repo = repoOf(url.searchParams.get('repo'))
    const version = await repoVersion(repo)
    sendJson(res, 200, {
      ok: true,
      repo,
      version,
      updating: activeJob !== null && !activeJob.done,
      job: activeJob ? jobView(activeJob, false) : null,
    })
    return
  }

  if (method === 'GET' && pathname === `${ROUTE_PREFIX}/check`) {
    const repo = repoOf(url.searchParams.get('repo'))
    sendJson(res, 200, { ok: true, ...(await checkForUpdates(repo)) })
    return
  }

  if (method === 'POST' && pathname === `${ROUTE_PREFIX}/start`) {
    let raw = ''
    for await (const chunk of req) raw += chunk
    let body = {}
    try {
      body = raw ? JSON.parse(raw) : {}
    } catch {
      sendError(res, 400, 'invalid JSON body')
      return
    }
    if (body.confirm !== true) {
      sendError(res, 400, 'confirm=true is required')
      return
    }
    const result = startUpdate({ repo: repoOf(body.repo) })
    sendJson(res, result.started ? 200 : 409, { ok: result.started, ...result })
    return
  }

  if (method === 'GET' && pathname === `${ROUTE_PREFIX}/poll`) {
    const jobId = url.searchParams.get('job')
    if (activeJob === null || activeJob.id !== jobId) {
      sendJson(res, 404, { ok: false, reason: 'job not found' })
      return
    }
    sendJson(res, 200, { ok: true, job: jobView(activeJob, true) })
    return
  }

  sendError(res, 404, 'not found')
}

/** Mount: register the agent tool and the loopback HTTP routes. */
export function apply(ctx, config) {
  resolvedRepo = (config && typeof config.repo === 'string' && config.repo.trim() !== '')
    ? config.repo.trim()
    : (process.env.DSH_UPDATER_REPO || DEFAULT_REPO)

  ctx.tools.register({
    name: 'dsh_update',
    description:
      'One-click self-update of the running DSH development checkout on this machine. '
      + 'action=status reports the repo path and current git version. action=check fetches the origin and reports how behind/ahead the local checkout is '
      + '(no worktree change, but needs the Clash proxy / network). '
      + 'action=start runs git pull --ff-only, then pnpm install, then npm run build in the checkout and returns a jobId immediately (work continues in background; poll it). '
      + 'action=poll reads progress and final result by jobId. '
      + 'IMPORTANT: never call action=start with confirm=true unless the user has explicitly approved an update right now; '
      + 'the plugin never restarts the dsh web server — after a successful update tell the user to restart dsh web.',
    parameters: TOOL_PARAMETERS,
    output: {
      schema: { type: 'object' },
      render: toolRender,
    },
    execute: toolExecute,
  })

  ctx.effect(() => {
    const route = {
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler: async (req, res) => {
        if (!isLoopback(req.socket?.remoteAddress ?? '')) {
          sendError(res, 403, 'loopback only')
          return
        }
        try {
          await handleHttp(req, res)
        } catch (error) {
          sendError(res, 500, error instanceof Error ? error.message : String(error))
        }
      },
    }
    return ctx.webServer.register(route)
  }, 'dsh-updater: routes')
}