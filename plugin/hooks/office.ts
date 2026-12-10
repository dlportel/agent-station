// Shared access to the office artifact's database, plus the engine closures
// the hooks hand to background work. A session reaches the database through
// the claude-artifacts MCP server of newer apps or, in older ones, through the
// built-in ArtifactData tool it replaces, whose arguments and results differ:
// callOffice speaks to the server and, once the session says it has no such
// tool, falls back to ArtifactData for good, translating both ways here and
// nowhere else. The rest of the engine only ever sees ArtifactData's arguments
// and its kind of reply. ArtifactData is the one to drop once no app has it.

export type EngineIo = {
  callTool: (call: Record<string, unknown>) => Promise<unknown>
  sleep: (ms: number) => Promise<void>
  status: (text: string | undefined) => void
  toast: (text: string) => void
  callMcp: (server: string, tool: string, args?: Record<string, unknown>) => Promise<any>
  cwd: () => Promise<string>
  sessionId: () => Promise<string>
  computerName: () => Promise<string | undefined>
  listDir: (path: string) => Promise<Array<{ name: string; kind: string }>>
  readText: (path: string) => Promise<string>
  writeText: (path: string, text: string) => Promise<void>
  runCommand: (argv: string[]) => Promise<{ exitCode: number; stdout: string; stderr?: string }>
  userProfile: () => Promise<string | undefined>
  pluginName: () => Promise<string | undefined>
  // The keeper's background task ids, held by the host for the session, so a
  // reload of the plugin still knows them; gone with the session's process,
  // like the tasks themselves.
  readKeepers?: () => Promise<string[]>
  // The host's clock, which tests can move; Date.now otherwise.
  now?: () => Promise<number>
  writeKeepers?: (ids: string[]) => Promise<void>
  // The generation of the session's dispatcher, kept in the host's state so a
  // reload of the plugin can tell the older loop to stop.
  readDispatcherGeneration?: () => Promise<string | undefined>
  writeDispatcherGeneration?: (generation: string) => Promise<void>
  // What the coordination session's orders pane draws, held by the host so a
  // write redraws it.
  writePanelOrders?: (orders: unknown[]) => Promise<void>
  writeOrdersNote?: (note: string) => Promise<void>
  // What became of each order this session proposed, by the tool_use_id of the
  // call that proposed it; null drops a card.
  readProposalCards?: () => Promise<Record<string, any>>
  writeProposalCards?: (changes: Record<string, any>) => Promise<void>
}

export type OfficeReply = {
  isOk: boolean
  text: string
  version: number | undefined
  isVersionMismatch: boolean
}

export type OfficeDoc = {
  id: string
  data: Record<string, any>
  version: number
}

const CALL_TIMEOUT_MS = 8_000

// A database call on the station, through either tool, whichever way its URL
// is written: the artifact is matched by its id (claude.ai/artifact/<id> or
// claude.ai/code/artifact/<uuid>, any case, any trailing part), never by text.
export function isOfficeCall(officeKeys: ReadonlySet<string>, tool: string, input: any): boolean {
  if (!isDataTool(tool) || officeKeys.size === 0) return false
  const key = artifactKey(dataCallView({ ...input, tool }).url)
  return !!key && officeKeys.has(key)
}

// The claude-artifacts server's tools, as a session names them.
const ARTIFACTS_TOOL = /^mcp__claude[-_]artifacts__([a-z_]+)$/
const ARTIFACTS_PREFIX = 'mcp__claude-artifacts__'
const ARTIFACTS_READS = new Set(['db_get', 'db_list', 'db_query', 'db_profiles', 'db_whoami', 'db_rules_get', 'db_usage'])
const ARTIFACTS_PAGE_CHANGES: Record<string, string> = { publish_files: 'publish', publish_version: 'publish', artifact_delete: 'delete' }
// A server tool is judged a read only when its name has a read verb and every other
// word is one too or a plain noun; one unknown word (apply, import, sync...), or no
// verb at all, makes it a change, so
// a tool the guard does not know yet cannot replace a station page unchecked.
const READ_VERBS = new Set(['get', 'read', 'list', 'search', 'find', 'query', 'view', 'show', 'whoami', 'download', 'fetch'])
const READ_NOUNS = new Set(['info', 'history', 'usage', 'artifact', 'artifacts', 'file', 'files', 'version', 'versions', 'asset', 'assets', 'page', 'pages',
  'comment', 'comments', 'type', 'types', 'profile', 'profiles'])
const artifactsToolOf = (tool: unknown) => String(tool ?? '').match(ARTIFACTS_TOOL)?.[1]

// Whether a tool reads or writes an artifact's database, through either tool.
export function isDataTool(tool: unknown): boolean {
  return tool === 'ArtifactData' || artifactsToolOf(tool)?.startsWith('db_') === true
}

// A claude-artifacts slug as the canonical URL of its artifact, so the station's
// guard reads it like any other: any form naming claude.ai/…/artifact/<id>
// (with or without a scheme, a title or a query) becomes that URL,
// and a bare id the URL it answers at. Anything else becomes '', which names no
// artifact (see isUnplaced in dataCallView).
function slugUrl(slug: unknown): string {
  const text = String(slug ?? '').trim()
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return `https://claude.ai/code/artifact/${text}`
  if (/^[A-Za-z0-9_-]+$/.test(text)) return `https://claude.ai/artifact/${text}`
  try {
    const parsed = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`)
    // The whole path must be the artifact's, optionally followed by one title segment, both as
    // written and decoded: a path the server could read as another artifact stays unplaced, and is refused.
    const shape = /^((\/code)?\/artifact\/[A-Za-z0-9_-]+)(\/[^/\\]*)?$/i
    const path = parsed.pathname.match(shape)?.[1]
    return /(^|\.)claude\.ai$/i.test(parsed.hostname) && path && shape.test(decodeURIComponent(parsed.pathname)) ? `https://claude.ai${path}` : ''
  } catch {
    return ''
  }
}
const splitPath = (path: unknown) => {
  const parts = String(path ?? '').split('/')
  return { collection: parts.slice(0, -1).join('/'), doc_id: parts[parts.length - 1] ?? '' }
}
const OP_ACTIONS: Record<string, string> = { set: 'set', merge: 'update', update: 'update', delete: 'delete' }

// A call of either tool as the ArtifactData or Artifact call it amounts to, for
// the station's guard: a claude-artifacts database call becomes an ArtifactData
// one (one op is that action on its document; several are a batch; a tool it
// does not know is a write), and a claude-artifacts publish or delete becomes
// an Artifact one. Any other call is returned as it is.
export function dataCallView(input: any): any {
  const name = artifactsToolOf(input?.tool)
  if (!name) return input
  const slug = String(input?.slug ?? input?.url ?? '').trim()
  const url = slugUrl(slug)
  // A page change naming an artifact the guard cannot place keeps the slug as its
  // URL and is flagged, so the guard refuses it as it would a station page's.
  const page = (action: string) => (url || !slug ? { tool: 'Artifact', url, action } : { tool: 'Artifact', url: slug, action, isUnplaced: true })
  if (ARTIFACTS_PAGE_CHANGES[name]) return page(ARTIFACTS_PAGE_CHANGES[name])
  // Any other tool of the server that is not plainly a read is judged as a change
  // of the page it names, so a tool the guard does not know yet cannot replace
  // a station page unchecked.
  if (!name.startsWith('db_')) {
    const words = name.split('_')
    if (words.some(word => READ_VERBS.has(word)) && words.every(word => READ_VERBS.has(word) || READ_NOUNS.has(word))) return input
    return page(words.includes('delete') ? 'delete' : 'publish')
  }
  const view: Record<string, unknown> = { tool: 'ArtifactData', url, ...(url || !slug ? {} : { isUnplaced: true }) }
  if (ARTIFACTS_READS.has(name)) return { ...view, action: name === 'db_get' ? 'get' : name === 'db_query' ? 'query' : name === 'db_list' ? 'list' : 'profiles', ...(input?.path ? splitPath(input.path) : { collection: input?.collection }) }
  if (name === 'db_str_replace') return { ...view, action: 'str_replace', ...splitPath(input?.path), data: { [String(input?.field ?? '')]: input?.new_str ?? input?.newStr } }
  const ops = Array.isArray(input?.ops) ? input.ops : []
  if (name === 'db_write' && ops.length === 1 && OP_ACTIONS[String(ops[0]?.op)]) {
    return { ...view, action: OP_ACTIONS[String(ops[0].op)], ...splitPath(ops[0].path), data: ops[0].data, if_version: ops[0].ifVersion }
  }
  return { ...view, action: 'batch', writes: ops }
}

// Which database tool this session answers to: the claude-artifacts server
// until the session says it has none, then ArtifactData.
const usesArtifactData = new WeakSet<EngineIo>()
const NO_ARTIFACTS_SERVER = /no (such )?tool named "?mcp__claude[-_]artifacts__/i
const NO_ARTIFACT_DATA = /no (such )?tool named "?ArtifactData/i

// ArtifactData, while the session has it. A session that has neither tool (its
// server's tools gone for a moment, as while the app restarts) tries the server
// again on its next call instead of staying on a tool it does not have.
async function callArtifactData(io: EngineIo, officeUrl: string, args: Record<string, unknown>): Promise<OfficeReply> {
  const reply = await callTool(io, { tool: 'ArtifactData', url: officeUrl, ...withoutUndefined(args) })
  if (!reply.isOk && NO_ARTIFACT_DATA.test(reply.text)) usesArtifactData.delete(io)
  return reply
}

// An ArtifactData call as the claude-artifacts call that does the same.
export function artifactsCall(officeUrl: string, args: Record<string, any>): Record<string, unknown> {
  const slug = officeUrl.replace(/[?#].*$/, '')
  const path = (collection: unknown, docId: unknown) => `${collection}/${docId}`
  const op = (write: any) => withoutUndefined({ op: write.op ?? write.action, path: path(write.collection, write.doc_id), data: write.data, ifVersion: write.if_version })
  const query = args.query ?? {}
  switch (args.action) {
    case 'get': return { tool: `${ARTIFACTS_PREFIX}db_get`, slug, path: path(args.collection, args.doc_id) }
    case 'list': return withoutUndefined({ tool: `${ARTIFACTS_PREFIX}db_list`, slug, collection: args.collection, limit: query.limit, cursor: query.cursor })
    case 'query': return withoutUndefined({
      tool: `${ARTIFACTS_PREFIX}db_query`, slug, collection: args.collection,
      where: Array.isArray(query.where) ? query.where.map(([field, opName, value]: unknown[]) => ({ field, op: opName, value })) : undefined,
      orderBy: query.order_by, limit: query.limit, cursor: query.cursor,
    })
    case 'batch': return { tool: `${ARTIFACTS_PREFIX}db_write`, slug, ops: (args.writes ?? []).map(op) }
    default: return { tool: `${ARTIFACTS_PREFIX}db_write`, slug, ops: [op({ ...args, op: args.action })] }
  }
}

const parseJson = (text: string): { value: any } | undefined => {
  try {
    return { value: JSON.parse(text) }
  } catch {
    return undefined
  }
}

// The first number named version in a reply's summary, at any depth (a write
// may give it per op).
function versionIn(value: any): number | undefined {
  if (!value || typeof value !== 'object') return undefined
  if (typeof value.version === 'number') return value.version
  for (const child of Object.values(value)) {
    const found = versionIn(child)
    if (found !== undefined) return found
  }
  return undefined
}

// A claude-artifacts reply in ArtifactData's words. The server answers with a
// summary object ({notice, count, exists, version, nextCursor...}), then the
// documents inside an <untrusted-document-…> tag, then a closing notice, each a
// block of its own. db_get puts the document's data alone in the tag, its
// version in the summary; db_list and db_query put one {"data","id","version"}
// per line. The translation gives the version first (parseVersion takes the
// first one it meets, and data may hold fields named like it, as modVersion),
// then one line per document as {"id","data","version"}, and a missing document
// as "No documents matched", so parseDocs, parseVersion and MISSING_DOC read
// both tools alike.
export function artifactsReplyText(args: Record<string, any>, text: string): string {
  const tagged: string[] = []
  const rest = text.replace(/<(untrusted-document[^>\s]*)[^>]*>([\s\S]*?)<\/\1>/gi, (_block: string, _tag: string, content: string) => {
    tagged.push(content)
    return '\n'
  })
  const summary = parseJson(rest.trim())?.value
    ?? rest.split(/\r?\n/).map(line => parseJson(line.trim())?.value).find(value => value && typeof value === 'object')
  if (summary?.exists === false) return 'No documents matched'
  const version = versionIn(summary)
  const docs: Array<{ id: string; data: any; version: number | undefined }> = []
  if (args.action === 'get') {
    const data = parseJson(tagged.join('\n').trim())?.value
    if (data && typeof data === 'object' && !Array.isArray(data)) docs.push({ id: String(args.doc_id ?? ''), data, version })
  } else {
    for (const line of tagged.join('\n').split(/\r?\n/)) {
      const doc = parseJson(line.trim())?.value
      if (doc && typeof doc.data === 'object' && doc.id !== undefined) docs.push({ id: String(doc.id), data: doc.data, version: Number(doc.version) })
    }
  }
  const first = version ?? docs[0]?.version
  const lines = [...(Number.isFinite(first) ? [`version ${first}`] : []), ...docs.map(doc => JSON.stringify(doc))]
  if (args.action === 'list' || args.action === 'query') lines.unshift(`${docs.length} documents`)
  return lines.join('\n') || text
}

export function artifactKey(url: unknown): string | undefined {
  try {
    const parsed = new URL(String(url ?? '').trim())
    if (!/(^|\.)claude\.ai$/i.test(parsed.hostname)) return undefined
    return parsed.pathname.match(/\/artifact\/([^/]+)/i)?.[1]?.toLowerCase()
  } catch {
    return undefined
  }
}

// Identifies one database call by what it does, so the mod can tell its own
// in-flight calls from the same tool called by the session's agent.
export function officeCallKey(raw: any): string {
  const input = dataCallView(raw)
  return JSON.stringify([input?.action ?? null, input?.collection ?? null, input?.doc_id ?? null, input?.if_version ?? null, input?.data ?? null, input?.query ?? null, input?.writes ?? null])
}

export async function callOffice(io: EngineIo, officeUrl: string, args: Record<string, unknown>): Promise<OfficeReply> {
  if (usesArtifactData.has(io)) return callArtifactData(io, officeUrl, args)
  const reply = await callTool(io, artifactsCall(officeUrl, args))
  if (!reply.isOk && NO_ARTIFACTS_SERVER.test(reply.text)) {
    usesArtifactData.add(io)
    return callArtifactData(io, officeUrl, args)
  }
  // A failed write that speaks of a version (a stale one, or one missing) is read
  // again and retried, as ArtifactData's version_mismatch is: that is always safe.
  const isWrite = !['get', 'list', 'query'].includes(String(args.action))
  if (!reply.isOk) return { ...reply, isVersionMismatch: reply.isVersionMismatch || (isWrite && /version/i.test(reply.text)) }
  const text = artifactsReplyText(args, reply.text)
  return { isOk: true, text, version: parseVersion(text), isVersionMismatch: false }
}

async function callTool(io: EngineIo, call: Record<string, unknown>): Promise<OfficeReply> {
  try {
    const outcome: any = await Promise.race([
      io.callTool(call),
      io.sleep(CALL_TIMEOUT_MS).then(() => ({ timedOut: true })),
    ])
    const text = outcome?.timedOut
      ? `no answer within ${CALL_TIMEOUT_MS / 1000} s`
      : String(outcome?.deny ?? outcome?.text ?? readResultText(outcome?.result) ?? JSON.stringify(outcome ?? ''))
    const isOk = !(outcome?.isError || outcome?.result?.isError || outcome?.deny || outcome?.timedOut) && !/db (write|read) failed/i.test(text)
    return {
      isOk,
      text,
      version: isOk ? parseVersion(text) : undefined,
      isVersionMismatch: /version_mismatch/i.test(text),
    }
  } catch (error) {
    const text = String((error as Error)?.message ?? error)
    return { isOk: false, text, version: undefined, isVersionMismatch: /version_mismatch/i.test(text) }
  }
}

function readResultText(result: any): string | undefined {
  if (typeof result === 'string') return result
  if (typeof result?.text === 'string') return result.text
  if (Array.isArray(result?.content)) return mcpText(result)
  return result === undefined ? undefined : JSON.stringify(result)
}

export function parseDocs(text: string): OfficeDoc[] {
  const docs: OfficeDoc[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{"id"')) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed?.id && parsed?.data) docs.push({ id: parsed.id, data: parsed.data, version: Number(parsed.version) })
    } catch {}
  }
  return docs
}

export function mcpText(result: any): string {
  return (result?.content ?? []).map((block: any) => block?.text ?? '').join('')
}

export function parseVersion(text: string): number | undefined {
  const match = text.match(/version\D{0,12}(\d+)/i)
  return match ? Number(match[1]) : undefined
}

export function withoutUndefined(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined))
}

const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])

// A short line saying what a tool call is about, shown on the station next to
// the tool: a file's name (never its folder), a search pattern, a command's
// program and first plain word, a site's host. Command arguments that could
// carry a secret (flags, paths, quotes, values with = or :) are left out.
export function toolDetail(tool: string, input: any): string | null {
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  const short = (value: string, max = 40) => {
    const line = value.split(/\r?\n/)[0].trim()
    return line.length > max ? `${line.slice(0, max - 1)}…` : line
  }
  const fileName = (path: string) => path.split(/[\/]/).filter(Boolean).pop() ?? ''
  let detail = ''
  if (FILE_TOOLS.has(tool)) detail = fileName(text(input?.file_path) || text(input?.notebook_path))
  else if (tool === 'Grep' || tool === 'Glob') detail = short(text(input?.pattern))
  else if (SHELL_TOOLS.has(tool)) {
    const words = text(input?.command).trim().split(/\s+/)
    const program = fileName(words[0] ?? '')
    const plain = words.slice(1).find(word => /^[A-Za-z][\w.-]*$/.test(word))
    detail = short([program, plain].filter(Boolean).join(' '), 30)
  } else if (tool === 'WebFetch') {
    try { detail = new URL(text(input?.url)).hostname } catch {}
  } else if (tool === 'WebSearch') detail = short(text(input?.query))
  else if (tool === 'Agent' || tool === 'Task') detail = short(text(input?.description) || text(input?.subagent_type))
  else if (tool === 'Skill') detail = short(text(input?.skill))
  else {
    const mcp = tool.match(/^mcp__(.+?)__(.+)$/)
    if (mcp) detail = short(`${mcp[1]} · ${mcp[2]}`)
  }
  return detail || null
}
