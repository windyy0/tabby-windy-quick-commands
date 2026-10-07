const fs = require('node:fs')
const path = require('node:path')

// Keep native dependencies outside webpack for both release and Dev builds.
function packageCaptionTooltip(outputPath) {
    const root = path.resolve(__dirname, '..')
    const destination = path.join(outputPath, 'native')
    fs.mkdirSync(destination, { recursive: true })
    fs.copyFileSync(path.join(root, 'src/native/caption-tooltip.cjs'), path.join(destination, 'caption-tooltip.cjs'))
    if (process.platform !== 'win32') return
    const koffiRoot = path.dirname(require.resolve('koffi'))
    const arch = process.arch
    const nativeRoot = path.join(root, 'node_modules', '@koromix', `koffi-win32-${arch}`)
    const binary = path.join(nativeRoot, `win32_${arch}`, 'koffi.node')
    if (!fs.existsSync(binary)) {
        throw new Error(`Caption tooltip build needs the Koffi Windows ${arch} binary`)
    }
    const runtimeFiles = ['index.cjs', 'src/koffi/index.cjs', 'src/koffi/src/static.cjs', 'package.json', 'LICENSE.txt']
    const files = [
        ...runtimeFiles.map(file => [path.join(koffiRoot, file), path.join('koffi', file)]),
        [binary, path.join('koffi/build/koffi', `win32_${arch}`, 'koffi.node')],
    ]
    for (const [source, relative] of files) {
        const target = path.join(destination, relative)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.copyFileSync(source, target)
    }
}

class CaptionTooltipAssetsPlugin {
    apply(compiler) {
        compiler.hooks.afterEmit.tap('CaptionTooltipAssets', () => packageCaptionTooltip(compiler.options.output.path))
    }
}
module.exports = { CaptionTooltipAssetsPlugin, packageCaptionTooltip }
