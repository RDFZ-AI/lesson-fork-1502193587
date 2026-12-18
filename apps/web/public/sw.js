/* 应用外壳缓存：/api 与 /samples 一律绕过；导航 network-first，哈希静态资源 cache-first */
const VERSION = new URL(self.location.href).searchParams.get('v') || 'dev'
const CACHE = `cuoti-shell-${VERSION}`
const SCOPE = self.registration.scope
const scopeUrl = (p) => new URL(p, SCOPE).toString()
const SHELL = [scopeUrl('./'), scopeUrl('index.html'), scopeUrl('manifest.webmanifest')]

/** 安装时是否已有旧版本在控制页面：用于判断“更新”还是“首次安装” */
const hadController = Boolean(self.registration.active)

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .catch(() => undefined),
  )
  self.skipWaiting()
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys.filter((k) => k.startsWith('cuoti-shell-') && k !== CACHE).map((k) => caches.delete(k)),
      )
      await self.clients.claim()
      if (hadController) {
        const clients = await self.clients.matchAll({ type: 'window' })
        for (const c of clients) c.postMessage({ type: 'SW_UPDATED', version: VERSION })
      }
    })(),
  )
})

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET') return
  if (url.origin !== self.location.origin) return

  const rel = url.pathname.startsWith(new URL(SCOPE).pathname)
    ? url.pathname.slice(new URL(SCOPE).pathname.length)
    : url.pathname
  // 接口与样本永远走网络，避免把批改结果写进离线包
  if (rel.startsWith('api/') || rel.startsWith('samples/')) return

  // 导航请求：network-first，3 秒无响应回落缓存外壳
  if (e.request.mode === 'navigate') {
    e.respondWith(
      (async () => {
        try {
          const fresh = await withTimeout(fetch(e.request), 3000)
          if (fresh && fresh.ok) {
            const cache = await caches.open(CACHE)
            cache.put(scopeUrl('index.html'), fresh.clone())
          }
          return fresh
        } catch {
          const hit = (await caches.match(e.request)) || (await caches.match(scopeUrl('index.html')))
          return hit || Response.error()
        }
      })(),
    )
    return
  }

  // 带哈希的构建产物：cache-first（文件名变了自然换缓存）
  if (/assets\/.+-[A-Za-z0-9_-]{6,}\.(?:js|css|woff2?|ttf|png|jpe?g|svg)$/.test(rel)) {
    e.respondWith(
      (async () => {
        const hit = await caches.match(e.request)
        if (hit) return hit
        const fresh = await fetch(e.request)
        if (fresh && fresh.ok) {
          const cache = await caches.open(CACHE)
          cache.put(e.request, fresh.clone())
        }
        return fresh
      })(),
    )
    return
  }

  // 其它同源资源：stale-while-revalidate
  e.respondWith(
    (async () => {
      const hit = await caches.match(e.request)
      const network = fetch(e.request)
        .then(async (fresh) => {
          if (fresh && fresh.ok) {
            const cache = await caches.open(CACHE)
            cache.put(e.request, fresh.clone())
          }
          return fresh
        })
        .catch(() => null)
      return hit || (await network) || Response.error()
    })(),
  )
})
