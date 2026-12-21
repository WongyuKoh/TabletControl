(() => {
  if (window !== window.top) return

  // Link.tsx already holds the fragment key in memory. Keep other editor preferences intact.
  localStorage.removeItem('paired')
  const setItem = Storage.prototype.setItem
  Storage.prototype.setItem = function (key, value) {
    if (this !== localStorage || key !== 'paired') setItem.call(this, key, value)
  }

  // App.tsx downloads a blob through a detached anchor. WebView cannot hand its URL to Android.
  // Retain only PNGs until revokeObjectURL, and pass bytes only when the editor clicks Download.
  const images = new Map()
  const create = URL.createObjectURL
  const revoke = URL.revokeObjectURL
  const click = HTMLAnchorElement.prototype.click
  URL.createObjectURL = (blob) => {
    const url = create.call(URL, blob)
    if (blob.type === 'image/png') images.set(url, blob)
    return url
  }
  URL.revokeObjectURL = (url) => {
    images.delete(url)
    revoke.call(URL, url)
  }
  HTMLAnchorElement.prototype.click = function () {
    const png = images.get(this.href)
    if (!png || !this.download) return click.call(this)
    if (png.size > 20 * 1024 * 1024) return TabletControlPng.postMessage(new ArrayBuffer(0))
    png.arrayBuffer()
      .then((bytes) => TabletControlPng.postMessage(bytes))
      .catch(() => TabletControlPng.postMessage(new ArrayBuffer(0)))
  }
})()
