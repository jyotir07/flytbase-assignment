// Prints an HTML file to an A4 PDF with Chromium (as the original DESIGN.pdf was) and reports the page count.
// Uses the Playwright installed in the qa workspace. Usage: see scripts/design_html.py.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [qaDir, htmlPath, pdfPath] = process.argv.slice(2);
const require = createRequire(pathToFileURL(qaDir + '/package.json').href);
const { chromium } = require('playwright');

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(pathToFileURL(htmlPath).href);
await page.pdf({ path: pdfPath, format: 'A4', preferCSSPageSize: true, printBackground: true });
await browser.close();
const pages = (readFileSync(pdfPath, 'latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
console.log(`pages: ${pages}`);
