import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const diagramDirectory = path.join(root, 'docs', 'assets', 'uml');
const diagrams = {
  '安全调用-异常处置时序图': 'gateway-exception-sequence',
  '安全调用-正常时序图': 'gateway-normal-sequence',
  '调用状态机图': 'call-state',
  '核心业务流程图': 'core-business-flow',
  '领域类图': 'domain-class',
  '通道状态机图': 'channel-state',
  '系统架构部署图': 'deployment',
  '用例图': 'use-case',
  '自动化处置活动图': 'automation-activity',
  '在线观察窗口活动图': 'online-observer-activity',
  '固定规则判定活动图': 'fixed-rule-activity',
  '自动任务状态机图': 'automation-task-state',
  '组件图': 'component',
  ER图: 'er',
};
const requestedPreview = process.argv[2];
if (process.argv.length > 3 || (requestedPreview && !Object.values(diagrams).includes(requestedPreview))) {
  throw new Error('Usage: node scripts/render-uml-previews.mjs [preview-name]');
}

await mkdir(diagramDirectory, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  for (const [source, preview] of Object.entries(diagrams)) {
    if (requestedPreview && requestedPreview !== preview) continue;
    const svgPath = path.join(diagramDirectory, `${source}.svg`);
    const svg = await readFile(svgPath, 'utf8');
    const viewBox = svg.match(/\bviewBox="[^"]*?\s([\d.]+)\s([\d.]+)"/);
    if (!viewBox) throw new Error(`Missing viewBox: ${svgPath}`);

    const width = Math.ceil(Number(viewBox[1]));
    const height = Math.ceil(Number(viewBox[2]));
    if (!(width > 0 && height > 0)) throw new Error(`Invalid viewBox: ${svgPath}`);

    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    try {
      await page.goto(pathToFileURL(svgPath).href);
      await page.evaluate(({ width, height }) => {
        const element = document.documentElement;
        element.setAttribute('width', String(width));
        element.setAttribute('height', String(height));
        element.style.maxWidth = 'none';
        element.style.backgroundColor = '#fff';
      }, { width, height });
      await page.evaluate(() => document.fonts.ready);
      await page.locator('svg').screenshot({
        path: path.join(diagramDirectory, `${preview}.png`),
        animations: 'disabled',
      });
      process.stdout.write(`${source}.svg -> ${preview}.png (${width}x${height})\n`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
