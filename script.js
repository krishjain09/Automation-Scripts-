/**
 * ONE SCRIPT. Run it, log in during the window it gives you,
 * then it automatically walks every category, opens every topic, and
 * saves each as a PDF using YOUR authenticated browser session --
 * so locked/paid content renders correctly (PrintFriendly can't see
 * that content since it fetches pages without your login cookies).
 *
 * PDF content is extracted with Mozilla's Readability algorithm (same
 * tech behind Firefox Reader View / Pocket / PrintFriendly) so the
 * output is clean article text, not a raw Ctrl+P of the whole page.
 *
 * FIX vs previous version: category/topic clicks now happen via
 * page.evaluate() using an index, instead of holding onto a Playwright
 * element handle across awaits. React re-renders the sidebar list after
 * every navigation, which can silently detach old handles -- clicking
 * by index inside the browser's own JS context avoids that entirely.
 *
 * Setup:
 *   npm init -y
 *   npm install playwright jsdom @mozilla/readability
 *   npx playwright install chromium
 *
 * Run:
 *   node script.js
 */

const { chromium } = require("playwright");
const path = require("path");
const fs = require("fs");
const readline = require("readline");
const { JSDOM } = require("jsdom");
const { Readability } = require("@mozilla/readability");

const HUB_URL = "https://algorithmxlr8.io/hld";

const outDir = path.join(__dirname, "HLD");
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir);

function waitForEnter(prompt) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) =>
    rl.question(prompt, () => {
      rl.close();
      resolve();
    }),
  );
}

function sanitize(name) {
  return (
    name
      .replace(/[\r\n]+/g, " ")
      .replace(/[\\/:*?"<>|]/g, "")
      .trim()
      .slice(0, 150) || "page"
  );
}

function buildCleanHtml(title, contentHtml) {
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  body { font-family: Georgia, 'Times New Roman', serif; max-width: 720px;
         margin: 40px auto; padding: 0 20px; color: #1a1a1a; line-height: 1.6; }
  h1 { font-size: 26px; margin-bottom: 4px; }
  h2, h3, h4 { font-family: Arial, sans-serif; margin-top: 28px;
               padding-bottom: 8px; border-bottom: 1px solid #999; }
  p { margin: 14px 0; font-size: 15px; }
  code, pre { font-family: 'Courier New', monospace; background: #f4f4f4;
              padding: 2px 6px; border-radius: 3px; }
  pre { padding: 12px; overflow-x: auto; }
  table { border-collapse: collapse; width: 100%; margin: 16px 0; }
  th, td { border: 1px solid #ccc; padding: 8px; text-align: left; font-size: 14px; }
  img, svg { max-width: 100%; height: auto; }
  a { color: #1a5fb4; }
</style>
</head>
<body>
<h1>${title}</h1>
${contentHtml}
</body>
</html>`;
}

// ---- evaluate-based helpers (no handles held across awaits) ----

const CATEGORY_SELECTOR = "ul > li > button";
const TOPIC_SELECTOR = "h4.truncate";

async function getCategoryLabels(page) {
  return page.evaluate((sel) => {
    return Array.from(document.querySelectorAll(sel)).map((btn) => {
      const span = btn.querySelector("span.text-left.truncate");
      const text = (span ? span.textContent : btn.innerText) || "";
      return text.split("\n")[0].trim();
    });
  }, CATEGORY_SELECTOR);
}

async function clickCategoryByIndex(page, index) {
  return page.evaluate(
    ({ sel, idx }) => {
      const els = document.querySelectorAll(sel);
      if (els[idx]) els[idx].click();
    },
    { sel: CATEGORY_SELECTOR, idx: index },
  );
}

async function getTopicLabels(page) {
  return page.evaluate((sel) => {
    return Array.from(document.querySelectorAll(sel)).map((el) =>
      el.textContent.trim(),
    );
  }, TOPIC_SELECTOR);
}

async function clickTopicByIndex(page, index) {
  return page.evaluate(
    ({ sel, idx }) => {
      const els = document.querySelectorAll(sel);
      if (els[idx]) els[idx].click();
    },
    { sel: TOPIC_SELECTOR, idx: index },
  );
}

// ---- PDF export ----

async function savePageAsPdf(page, url, topicLabel, categoryDir) {
  await page.goto(url, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(1500);

  const rawHtml = await page.content();

  const dom = new JSDOM(rawHtml, { url });
  const article = new Readability(dom.window.document).parse();

  const title = topicLabel;

  let contentHtml = article && article.content ? article.content : rawHtml;
  const contentDom = new JSDOM(`<body>${contentHtml}</body>`);
  const body = contentDom.window.document.body;
  body.querySelectorAll("div, span").forEach((el) => {
    const hasMedia = el.querySelector("img, svg, table, canvas, video");
    const text = el.textContent.trim();
    if (!text && !hasMedia) el.remove();
  });
  contentHtml = body.innerHTML;

  const cleanHtml = buildCleanHtml(title, contentHtml);

  const printPage = await page.context().newPage();
  await printPage.setContent(cleanHtml, { waitUntil: "networkidle" });

  const filePath = path.join(categoryDir, `${sanitize(title)}.pdf`);
  await printPage.pdf({
    path: filePath,
    format: "A4",
    printBackground: true,
    margin: { top: "20px", bottom: "20px" },
  });
  await printPage.close();

  console.log(`  Saved: ${sanitize(title)}.pdf`);
}

// ---- main ----

(async () => {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto(HUB_URL, { waitUntil: "networkidle", timeout: 60000 });

  console.log(`
========================================================
Log into your paid account now in the browser window.
Take whatever time you need -- no rush.
Come back here and press Enter when you're fully logged in.
========================================================
`);
  await waitForEnter("Press Enter once logged in to start automation... ");
  console.log("\nStarting automation...\n");

  await page.goto(HUB_URL, { waitUntil: "networkidle", timeout: 60000 });

  const categoryLabels = await getCategoryLabels(page);
  console.log(`Found ${categoryLabels.length} categories.\n`);

  const discovered = new Set();

  for (let i = 0; i < categoryLabels.length; i++) {
    const label = categoryLabels[i];
    console.log(`Category: ${label}`);

    const categoryDir = path.join(outDir, sanitize(label));
    if (!fs.existsSync(categoryDir))
      fs.mkdirSync(categoryDir, { recursive: true });

    await clickCategoryByIndex(page, i);
    await page.waitForTimeout(1000);

    const topicLabels = await getTopicLabels(page);
    console.log(`  ${topicLabels.length} topics found`);

    for (let j = 0; j < topicLabels.length; j++) {
      try {
        // Re-read labels fresh each time in case the DOM shifted slightly
        const freshTopicLabels = await getTopicLabels(page);
        const topicLabel = freshTopicLabels[j] || topicLabels[j];

        await clickTopicByIndex(page, j);
        await page.waitForTimeout(1500);

        const url = page.url();
        if (url !== HUB_URL && !discovered.has(url)) {
          discovered.add(url);
          console.log(`    -> ${topicLabel} (${url})`);
          await savePageAsPdf(page, url, topicLabel, categoryDir);
        }

        await page.goBack({ waitUntil: "networkidle", timeout: 15000 });
        await page.waitForTimeout(800);

        // Re-open the same category (goBack lands on the hub view)
        await clickCategoryByIndex(page, i);
        await page.waitForTimeout(800);
      } catch (e) {
        console.log(`    Row ${j} failed: ${e.message}`);
      }
    }
    console.log("");
  }

  fs.writeFileSync(
    path.join(__dirname, "discovered_urls_hld.json"),
    JSON.stringify([...discovered], null, 2),
  );

  console.log(`\nDone. ${discovered.size} topics saved to HLD/`);
  await browser.close();
})();
