import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'

const SITE = 'https://mdsub.top'
const DEFAULT_IMG = `${SITE}/android-chrome-512x512.png`
const SKIP_IMG = /(logo|favicon|icon-|avatar|emoji)/i
const OG_DIR = 'og'
const OG_SIZE = 600
const OG_QUALITY = 78

const escapeAttr = (value: string) =>
  (value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

async function collectHtmlFiles(dir: string, acc: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await collectHtmlFiles(full, acc)
    } else if (entry.name.endsWith('.html')) {
      acc.push(full)
    }
  }
  return acc
}

async function exists(target: string): Promise<boolean> {
  try {
    const info = await stat(target)
    return info.isFile()
  } catch {
    return false
  }
}

function pickContentImage(html: string): string | null {
  const mainMatch = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)
  const scope = mainMatch ? mainMatch[1] : html
  const imgPattern = /<img\b[^>]*>/gi
  let tag: RegExpExecArray | null
  while ((tag = imgPattern.exec(scope))) {
    const full = tag[0]
    const srcMatch = full.match(/\bsrc="([^"]+)"/i)
    if (!srcMatch) continue
    const src = srcMatch[1]
    if (SKIP_IMG.test(full) || SKIP_IMG.test(src)) continue
    if (/\.svg(\?|#|$)/i.test(src)) continue
    if (src.startsWith('data:')) continue
    return src
  }
  return null
}

function readTitle(html: string): string {
  return html.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim() || ''
}

function readDescription(html: string): string {
  const byName = html.match(/<meta\s+name="description"\s+content="([^"]*)"/i)
  if (byName) return byName[1]
  const byProperty = html.match(/<meta\s+property="description"\s+content="([^"]*)"/i)
  return byProperty ? byProperty[1] : ''
}

function buildMetaTags(title: string, description: string, image: string): string {
  return [
    `<meta property="og:type" content="article">`,
    `<meta property="og:site_name" content="漫迪小站">`,
    `<meta property="og:title" content="${escapeAttr(title)}">`,
    `<meta property="og:description" content="${escapeAttr(description)}">`,
    `<meta property="og:image" content="${escapeAttr(image)}">`,
    `<meta property="og:image:alt" content="${escapeAttr(title)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeAttr(title)}">`,
    `<meta name="twitter:description" content="${escapeAttr(description)}">`,
    `<meta name="twitter:image" content="${escapeAttr(image)}">`,
  ].join('\n    ')
}

function fileNameFromPath(pageFile: string, outDir: string): string {
  const rel = pageFile.slice(outDir.length).replace(/^[/\\]/, '')
  return rel.replace(/\.html$/, '').replace(/[/\\]/g, '_')
}

async function makeOgImage(sourceFile: string, targetFile: string): Promise<string | null> {
  try {
    const info = await sharp(sourceFile)
      .resize(OG_SIZE, OG_SIZE, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: OG_QUALITY, mozjpeg: true })
      .toFile(targetFile)
    return `${info.width}x${info.height}`
  } catch (err) {
    console.log(`[ogp] 压缩失败 ${sourceFile}：${(err as Error).message}`)
    return null
  }
}

export async function injectOgp(outDir: string): Promise<void> {
  if (!outDir) return

  const ogDir = join(outDir, OG_DIR)
  await mkdir(ogDir, { recursive: true })

  const files = await collectHtmlFiles(outDir).then(list =>
    list.filter(file => !file.startsWith(ogDir))
  )

  let injected = 0
  let skipped = 0
  let compressed = 0

  for (const file of files) {
    let html = await readFile(file, 'utf8')
    if (html.includes('property="og:image"')) {
      skipped++
      continue
    }

    const rawImage = pickContentImage(html)
    let absoluteImage = DEFAULT_IMG

    if (rawImage) {
      const remote = /^(https?:)?\/\//i.test(rawImage)
      if (remote) {
        absoluteImage = new URL(rawImage, SITE).href
      } else {
        const decoded = decodeURIComponent(rawImage.split(/[?#]/)[0])
        const localFile = join(outDir, decoded.replace(/^\//, ''))
        const ogFile = join(ogDir, `${fileNameFromPath(file, outDir)}.jpg`)

        if (await exists(localFile)) {
          const size = await makeOgImage(localFile, ogFile)
          if (size) {
            absoluteImage = `${SITE}/${OG_DIR}/${fileNameFromPath(file, outDir)}.jpg`
            compressed++
          } else {
            absoluteImage = new URL(rawImage, SITE).href
          }
        } else {
          absoluteImage = new URL(rawImage, SITE).href
        }
      }
    }

    const title = readTitle(html)
    const description = readDescription(html)
    const tags = buildMetaTags(title, description, absoluteImage)

    html = html.replace('</head>', `    ${tags}\n  </head>`)
    await writeFile(file, html)
    injected++
  }

  console.log(
    `[ogp] 注入 ${injected} 个页面（压缩 ${compressed} 张缩略图），跳过 ${skipped} 个已存在页面`
  )
}
