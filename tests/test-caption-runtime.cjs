const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { EventEmitter } = require('node:events')
const koffi = require('koffi')

const root = process.argv[2]
const helpers = ['stable', 'dev'].map(owner => {
    const file = path.join(root, owner, 'caption-tooltip.cjs')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.copyFileSync(path.join(__dirname, '../src/native/caption-tooltip.cjs'), file)
    return require(file)
})
const user = koffi.load('user32.dll')
const create = user.func('void * __stdcall CreateWindowExW(uint32_t extendedStyle, str16 className, str16 title, uint32_t style, int32_t x, int32_t y, int32_t width, int32_t height, void *parent, void *menu, void *instance, void *data)')
const destroy = user.func('int32_t __stdcall DestroyWindow(void *hwnd)')
const hwnd = create(0, 'STATIC', 'Wqc runtime test', 0, 0, 0, 0, 0, -3n, null, null, null)
assert(hwnd)
const win = Object.assign(new EventEmitter(), {
    id: 1, webContents: new EventEmitter(),
    getNativeWindowHandle() { const handle = Buffer.alloc(8); handle.writeBigUInt64LE(hwnd); return handle },
})
const originalLoad = Module._load
const originalType = process.type
Module._load = function (name, ...args) {
    return name === 'electron' ? { BrowserWindow: { fromId: () => win } } : originalLoad.call(this, name, ...args)
}
process.type = 'browser'
try {
    assert.equal(helpers[0].installForWindowId(1, { windowControlsOverlay: true, owner: 'stable', runtimeDirectory: path.join(root, 'stable-data') }).installed, true)
    assert.equal(helpers[1].installForWindowId(1, { windowControlsOverlay: true, owner: 'dev', runtimeDirectory: path.join(root, 'dev-data') }).alreadyInstalled, true)
    const binary = path.join(root, 'stable-data/native-runtime', koffi.version, process.arch, 'build/koffi', `win32_${process.arch}`, 'koffi.node')
    assert(fs.existsSync(binary), 'The architecture-specific npm dependency must be copied into the runtime cache')
    assert(!fs.existsSync(path.join(root, 'dev-data')), 'The second channel must reuse the first channel engine and native library')
    assert.equal(helpers[0].detachForWindowId(1, 'stable'), true)
    assert.equal(helpers[1].installForWindowId(1, { windowControlsOverlay: true, owner: 'dev' }).alreadyInstalled, true)
    assert.equal(helpers[1].detachForWindowId(1, 'dev'), true)
    console.log('[PASS] Architecture-specific dependency fallback and shared stable/Dev native runtime')
} finally {
    Module._load = originalLoad
    if (originalType === undefined) delete process.type
    else process.type = originalType
    win.emit('closed')
    destroy(hwnd)
}
