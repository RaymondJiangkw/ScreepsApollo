const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { analyze, root } = require('./analyze.cjs')

function snapshotSources() {
    const snapshot = new Map()
    function read(directory) {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const file = path.join(directory, entry.name)
            if (entry.isDirectory()) read(file)
            else if (entry.isFile() && /\.tsx?$/.test(entry.name)) snapshot.set(file, fs.readFileSync(file, 'utf8'))
        }
    }
    read(path.join(root, 'src'))
    const config = path.join(root, 'tsconfig.json')
    snapshot.set(config, fs.readFileSync(config, 'utf8'))
    const hash = createHash('sha256')
    for (const [file, source] of snapshot) hash.update(file + '\0' + source + '\0')
    return { snapshot, revision: hash.digest('hex') }
}

const assets = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/view.css', ['view.css', 'text/css; charset=utf-8']],
    ['/view.js', ['view.js', 'text/javascript; charset=utf-8']]
])
let cache
const server = http.createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'")
    const pathname = new URL(request.url, 'http://localhost').pathname
    try {
        if (pathname === '/api/flow') {
            const { snapshot, revision } = snapshotSources()
            const etag = `"${revision}"`
            if (cache?.revision !== revision) {
                const model = analyze(snapshot, revision)
                cache = { revision, snapshot, json: JSON.stringify(model) }
            }
            response.setHeader('ETag', etag)
            if (request.headers['if-none-match'] === etag) {
                response.writeHead(304).end()
            } else {
                response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(cache.json)
            }
            return
        }
        if (pathname === '/api/source') {
            const query = new URL(request.url, 'http://localhost').searchParams
            const file = query.get('file') || ''
            const source = file.startsWith('src/') ? cache?.snapshot.get(path.join(root, file)) : undefined
            if (source !== undefined && path.relative(root, path.join(root, file)) === file) {
                response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(source)
                return
            }
        }
        const asset = assets.get(pathname)
        if (asset) {
            response.writeHead(200, { 'Content-Type': asset[1] }).end(fs.readFileSync(path.join(__dirname, asset[0])))
        } else {
            response.writeHead(404).end('Not found')
        }
    } catch (error) {
        console.error(error)
        response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Source analysis failed')
    }
})

const port = Number(process.env.BOT_FLOW_PORT ?? 4173)
server.listen(port, '127.0.0.1', () => {
    console.log(`Apollo Bot Flow  http://127.0.0.1:${server.address().port}`)
})
