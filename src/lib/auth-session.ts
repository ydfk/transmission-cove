import type { Credentials, Server } from './types'
import { requestUrl } from './request-url'

const key = 'transmission-web.v1.auth.session'
export interface AuthSession { endpoint: string; credentials: Credentials }

export function authEndpoint(server: Server): string {
  return requestUrl(server.remoteTarget ?? server.address ?? server.url)
}

export function readAuthSession(): AuthSession | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null') as AuthSession | null
    if (typeof value?.endpoint === 'string' && typeof value.credentials?.username === 'string' && typeof value.credentials.password === 'string') return value
  } catch { /* 存储不可用或记录损坏时重新登录。 */ }
  return undefined
}

export function saveAuthSession(server: Server, credentials?: Credentials): AuthSession | undefined {
  const value = credentials ? { endpoint: authEndpoint(server), credentials } : undefined
  // 仅保留当前标签页、当前目标的凭据；不写入长期 localStorage。
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value))
    else sessionStorage.removeItem(key)
  } catch { /* 隐私模式下仍可在内存中使用本次登录。 */ }
  return value
}

function decodeCredential(value: string): string {
  try { return decodeURIComponent(value) } catch { return value }
}

/**
 * 读取页面 URL 中携带的 Basic Auth 凭据（兼容 Chromium 隐藏 location.href 但保留 document.URL 的场景）。
 */
export function readUrlBasicCredentials(
  urls: (string | undefined)[] = [globalThis.location?.href, globalThis.document?.URL],
): Credentials | undefined {
  for (const raw of urls) {
    if (!raw) continue
    try {
      const parsed = new URL(raw)
      if (parsed.username || parsed.password) {
        return { username: decodeCredential(parsed.username), password: decodeCredential(parsed.password) }
      }
    } catch { /* 忽略无法解析的地址。 */ }
  }
  return undefined
}

function defaultCredentialsProbe(): boolean {
  try {
    new Request('./api/server')
    return false
  } catch (error) {
    return String(error).includes('credentials')
  }
}

/**
 * 检测当前文档是否携带显式或被浏览器隐藏的 URL 凭据。
 */
export function hasUrlCredentials(
  urls: (string | undefined)[] = [globalThis.location?.href, globalThis.document?.URL],
  probe: () => boolean = defaultCredentialsProbe,
): boolean {
  if (readUrlBasicCredentials(urls)) return true
  try { return probe() } catch { return false }
}

/**
 * 通过同源 XHR 触发一次 401 Basic 握手，引导浏览器将 URL 凭据写入 HTTP Basic Auth 缓存。
 * 注意：默认必须传入相对路径，以便 XHR 按含凭据的 document.baseURI 解析并自动附带凭据重试。
 */
export function bootstrapBasicAuth(endpoint = './api/cove-auth'): Promise<boolean> {
  return new Promise(resolve => {
    const xhr = new XMLHttpRequest()
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      resolve(ok)
    }
    xhr.open('GET', endpoint)
    xhr.timeout = 5000
    xhr.onload = () => {
      if (xhr.status === 204 && readUrlBasicCredentials([globalThis.location?.href])) {
        try {
          history.replaceState(null, '', `${location.pathname}${location.search}${location.hash}`)
        } catch { /* 忽略受限环境下的历史记录改写错误，避免阻塞握手流程。 */ }
      }
      finish(xhr.status === 204)
    }
    xhr.onerror = () => finish(false)
    xhr.ontimeout = () => finish(false)
    try { xhr.send() } catch { finish(false) }
  })
}
