import { test, expect } from '@playwright/test'
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createDemoTorrents } from '../src/lib/demo'
import { createApp } from '../server/index.mjs'

for (const mode of ['url', 'browser'] as const) test(`原生 HTTP Basic ${mode} 登录后自动连接并支持刷新`, async ({ browser, baseURL }) => {
  const username = 'basic-fixture', password = 'fixture:p@ss'
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  let challenges = 0, rpcSuccess = 0
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== authorization) {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Transmission"' }); response.end(); return
    }
    if (request.url === '/transmission/rpc') {
      if (request.headers['x-transmission-session-id'] !== 'basic-session') {
        challenges++; response.writeHead(409, { 'X-Transmission-Session-Id': 'basic-session' }); response.end(); return
      }
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      const result = body.method === 'session-get' ? { version: '4.0.6' } : body.method === 'torrent-get' ? { torrents: createDemoTorrents(2) } : {}
      rpcSuccess++; response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ result: 'success', arguments: result })); return
    }
    // 真实 HTTP 服务负责认证；仅静态页面交给隔离 Vite，不使用路由 mock 代替认证缓存。
    try {
      const upstream = await fetch(new URL(request.url!, baseURL))
      response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'text/plain' })
      response.end(Buffer.from(await upstream.arrayBuffer()))
    } catch { response.writeHead(502); response.end() }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const context = await browser.newContext(mode === 'browser' ? { httpCredentials: { username, password, origin } } : {})
  try {
    const page = await context.newPage()
    const url = new URL('/transmission/web/', origin)
    if (mode === 'url') { url.username = username; url.password = password }
    await page.goto(url.href)
    await expect(page.locator('.torrent-row')).toHaveCount(2)
    await expect(page.getByRole('dialog', { name: '登录 Transmission' })).toHaveCount(0)
    await expect(page.locator('.status-address')).toHaveAttribute('title', `${origin}/transmission/rpc`)
    await page.reload()
    await expect(page.locator('.torrent-row')).toHaveCount(2)
    await expect(page.getByRole('dialog', { name: '登录 Transmission' })).toHaveCount(0)
    expect(challenges).toBeGreaterThanOrEqual(2)
    expect(rpcSuccess).toBeGreaterThanOrEqual(4)
    expect(await page.evaluate(() => sessionStorage.getItem('transmission-web.v1.auth.session'))).toBeNull()
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(username)
  } finally {
    await context.close(); server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})

test('Docker 独立部署版通过跨源 window.open 携带 URL Basic 凭据可自动登录并支持刷新', async ({ browser, baseURL }) => {
  const username = 'basic-fixture', password = 'fixture:p@ss'
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  let rpcSuccess = 0, coveAuthChallenges = 0
  const rpcServer = createServer(async (request, response) => {
    if (request.headers.authorization !== authorization) {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Transmission"' }); response.end(); return
    }
    if (request.headers['x-transmission-session-id'] !== 'docker-session') {
      response.writeHead(409, { 'X-Transmission-Session-Id': 'docker-session' }); response.end(); return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const result = body.method === 'session-get' ? { version: '4.0.6' } : body.method === 'torrent-get' ? { torrents: createDemoTorrents(2) } : {}
    rpcSuccess++; response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ result: 'success', arguments: result }))
  })
  await new Promise<void>(resolve => rpcServer.listen(0, '127.0.0.1', resolve))
  const rpcOrigin = `http://127.0.0.1:${(rpcServer.address() as AddressInfo).port}`

  const coveApp = createApp({ servers: [{ id: 'docker-mock', name: 'Docker Mock', url: `${rpcOrigin}/transmission/rpc` }] })
  await new Promise<void>(resolve => coveApp.listen(0, '127.0.0.1', resolve))
  const covePort = (coveApp.address() as AddressInfo).port

  const gateway = createServer(async (request, response) => {
    const pathname = new URL(request.url!, 'http://localhost').pathname
    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/cove-auth' && !request.headers.authorization) coveAuthChallenges++
      // 使用 http.request 原样保留 Host/Origin 请求头，避免 undici fetch 改写 Host 触发跨站校验 403。
      const proxyReq = httpRequest(
        { hostname: '127.0.0.1', port: covePort, path: request.url, method: request.method, headers: request.headers },
        proxyRes => {
          response.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers)
          proxyRes.pipe(response)
        },
      )
      proxyReq.on('error', () => { response.writeHead(502); response.end() })
      request.pipe(proxyReq)
      return
    }
    try {
      const upstream = await fetch(new URL(request.url!, baseURL))
      response.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'text/plain' })
      response.end(Buffer.from(await upstream.arrayBuffer()))
    } catch { response.writeHead(502); response.end() }
  })
  const launcher = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end('<button id="open">open</button><script>document.getElementById("open").onclick=()=>window.open(location.hash.slice(1),"_blank","noopener,noreferrer")</script>')
  })
  await Promise.all([
    new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve)),
    new Promise<void>(resolve => launcher.listen(0, '127.0.0.1', resolve)),
  ])
  const gatewayOrigin = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`
  const launcherOrigin = `http://127.0.0.1:${(launcher.address() as AddressInfo).port}`

  const validContext = await browser.newContext()
  const wrongContext = await browser.newContext()
  try {
    // 1) 正确凭据通过跨源 window.open 打开 Docker 独立部署版
    const validTarget = new URL('/', gatewayOrigin)
    validTarget.username = username
    validTarget.password = password
    const page = await validContext.newPage()
    await page.goto(`${launcherOrigin}/#${validTarget.href}`)
    const [popup] = await Promise.all([validContext.waitForEvent('page'), page.click('#open')])
    await expect(popup.locator('.torrent-row')).toHaveCount(2)
    await expect(popup.getByRole('dialog', { name: '登录 Transmission' })).toHaveCount(0)
    await popup.reload()
    await expect(popup.locator('.torrent-row')).toHaveCount(2)
    await expect(popup.getByRole('dialog', { name: '登录 Transmission' })).toHaveCount(0)
    expect(coveAuthChallenges).toBeGreaterThanOrEqual(1)
    expect(rpcSuccess).toBeGreaterThanOrEqual(4)
    expect(await popup.evaluate(() => sessionStorage.getItem('transmission-web.v1.auth.session'))).toBeNull()
    expect(await popup.evaluate(() => JSON.stringify(localStorage))).not.toContain(username)
    expect(await popup.evaluate(() => JSON.stringify(localStorage))).not.toContain(password)

    // 2) 错误凭据不应触发浏览器原生认证弹窗或卡死，应弹出 Cove 登录弹窗
    const wrongTarget = new URL('/', gatewayOrigin)
    wrongTarget.username = username
    wrongTarget.password = 'wrong-pass'
    const wrongPage = await wrongContext.newPage()
    await wrongPage.goto(`${launcherOrigin}/#${wrongTarget.href}`)
    const [wrongPopup] = await Promise.all([wrongContext.waitForEvent('page'), wrongPage.click('#open')])
    await expect(wrongPopup.getByRole('dialog', { name: '登录 Transmission' })).toBeVisible()
  } finally {
    await validContext.close()
    await wrongContext.close()
    for (const s of [launcher, gateway, coveApp, rpcServer]) {
      s.closeAllConnections()
      await new Promise<void>(resolve => s.close(() => resolve()))
    }
  }
})
