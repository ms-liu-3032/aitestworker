import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { chromium } from 'playwright-core'
import { runUiMapping } from '../dist/automation.js'

const require = createRequire(import.meta.url)
const { resolveBrowser, DEFAULT_CONFIG } = require('local-browser-worker')
const browserInfo = resolveBrowser(DEFAULT_CONFIG, process.platform)

test('stable semantic locator is discovered, probed and recorded as a healed branch', { skip: !browserInfo }, async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><button id="submit-action" data-semantic-key="primary.submit">当前提交文案</button>
      <div id="result" hidden>已完成</div><script>
      document.getElementById('submit-action').addEventListener('click',()=>document.getElementById('result').hidden=false)
      </script>`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ executablePath: browserInfo.executablePath, headless: true })
  try {
    const origin = `http://127.0.0.1:${server.address().port}`
    const mapping = { caseNo: 'UI-HEAL', page: '/', executionPolicy: { probeRounds: 3, stableRounds: 2,
      probeTotalMs: 1_000 }, steps: [{ type: 'click', waitBefore: 10,
      locator: { by: 'text', value: '旧提交文案', semanticKey: 'primary.submit', controlType: 'button' } }],
      assertions: [{ by: 'css', value: '#result', expected: '已完成' }] }
    const result = await runUiMapping(await browser.newPage(), mapping, new URL(origin))
    assert.equal(result.result, 'PASS', result.failureReason)
    assert.equal(result.healedLocators.length, 1)
    assert.equal(result.healedLocators[0].locator.by, 'css')
    assert.equal(result.healedLocators[0].locator.value, '#submit-action')
  } finally {
    await browser.close()
    await new Promise(resolve => server.close(resolve))
  }
})

test('declared page locale selects reviewed locator variant without changing the case text', { skip: !browserInfo }, async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html><html lang="en-US"><button class="localized-submit">Submit</button>
      <div id="result" hidden>done</div><script>
      document.querySelector('.localized-submit').addEventListener('click',()=>document.getElementById('result').hidden=false)
      </script></html>`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ executablePath: browserInfo.executablePath, headless: true })
  try {
    const origin = `http://127.0.0.1:${server.address().port}`
    const mapping = { caseNo: 'UI-LOCALE', page: '/', steps: [{ type: 'click',
      locator: { by: 'text', value: '提交', semanticKey: 'primary.submit',
        localizedFallbacks: { en: [{ by: 'css', value: '.localized-submit' }] } } }],
      assertions: [{ by: 'css', value: '#result', expected: 'done' }] }
    const result = await runUiMapping(await browser.newPage(), mapping, new URL(origin))
    assert.equal(result.result, 'PASS', result.failureReason)
    assert.equal(result.detectedLocale, 'en-us')
    assert.equal(result.healedLocators.length, 0)
  } finally {
    await browser.close()
    await new Promise(resolve => server.close(resolve))
  }
})

test('explicit locale normalization restores the original account language after execution', { skip: !browserInfo }, async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    const settings = request.url?.startsWith('/settings')
    response.end(`<!doctype html><html><body>${settings ? `
      <button id="to-zh">to zh</button><button id="to-en">to en</button><div id="locale-state"></div>`
      : `<button id="business-submit">submit</button><div id="result" hidden>done</div>`}
      <script>const locale=localStorage.getItem('locale')||'en-US';document.documentElement.lang=locale;
      ${settings ? `document.getElementById('locale-state').textContent=locale;
      document.getElementById('to-zh').onclick=()=>{localStorage.setItem('locale','zh-CN');document.documentElement.lang='zh-CN';document.getElementById('locale-state').textContent='zh-CN'};
      document.getElementById('to-en').onclick=()=>{localStorage.setItem('locale','en-US');document.documentElement.lang='en-US';document.getElementById('locale-state').textContent='en-US'};`
      : `document.getElementById('business-submit').onclick=()=>document.getElementById('result').hidden=false;`}</script></body></html>`)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ executablePath: browserInfo.executablePath, headless: true })
  try {
    const origin = `http://127.0.0.1:${server.address().port}`
    const page = await browser.newPage()
    const mapping = { caseNo: 'UI-LOCALE-NORMALIZE', page: '/', steps: [{ type: 'click',
      locator: { by: 'css', value: '#business-submit' } }], assertions: [{ by: 'css', value: '#result', expected: 'done' }],
      localeNormalization: { targetLocale: 'zh-CN', settingsPage: '/settings',
        prepareSteps: [{ type: 'click', locator: { by: 'css', value: '#to-zh' } }],
        preparedAssertion: { by: 'css', value: '#locale-state', expected: 'zh-CN' },
        restoreByLocale: { en: { steps: [{ type: 'click', locator: { by: 'css', value: '#to-en' } }],
          assertion: { by: 'css', value: '#locale-state', expected: 'en-US' } } } } }
    const result = await runUiMapping(page, mapping, new URL(origin))
    assert.equal(result.result, 'PASS', result.failureReason)
    assert.equal(await page.evaluate(() => localStorage.getItem('locale')), 'en-US')
  } finally {
    await browser.close()
    await new Promise(resolve => server.close(resolve))
  }
})
