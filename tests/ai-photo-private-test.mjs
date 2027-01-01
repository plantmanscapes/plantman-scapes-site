import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startMockApi } from "./mock-analyze-photo-server.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const COMMUNITY_URL = "https://chat.whatsapp.com/KlzG7qubkBb25fTcP6VQLL";
const VIEWPORTS = [
  { name: "mobile-390", width: 390, height: 844 },
  { name: "desktop-1366", width: 1366, height: 768 }
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".pdf": "application/pdf",
  ".webmanifest": "application/manifest+json"
};

function startStaticServer() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";
    const filePath = normalize(join(ROOT, pathname));
    if (!filePath.startsWith(ROOT) || !existsSync(filePath)) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const type = MIME[extname(filePath).toLowerCase()] || "application/octet-stream";
    res.writeHead(200, { "Content-Type": type });
    res.end(readFileSync(filePath));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function record(results, viewport, name, ok, detail) {
  results.push({ viewport, name, ok, detail: detail || "" });
  const mark = ok ? "PASS" : "FAIL";
  console.log(`[${mark}] ${viewport} :: ${name}${detail ? " — " + detail : ""}`);
}

async function noHorizontalOverflow(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const body = document.body;
    const width = window.innerWidth;
    return doc.scrollWidth <= width + 1 && body.scrollWidth <= width + 1;
  });
}

async function visibleLinkTexts(page) {
  return page.evaluate(() => {
    return Array.from(document.querySelectorAll("a, button"))
      .filter((el) => {
        const style = window.getComputedStyle(el);
        return style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
      })
      .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim());
  });
}

async function openAskPlantman(page) {
  await page.locator("#chatLaunch").click();
  await page.locator("#chatPanel.is-open").waitFor();
}

async function closePanel(page) {
  const close = page.locator(".panel.is-open [data-close]").first();
  if (await close.count()) await close.click();
  await page.locator(".panel.is-open").waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
}

async function runViewport(browser, sitePort, apiPort, viewport, fixtures, results) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height }
  });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  const origin = `http://127.0.0.1:${sitePort}`;
  const apiBase = `http://127.0.0.1:${apiPort}`;

  // 1. Flag OFF
  consoleErrors.length = 0;
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  const aiHidden = await page.locator("#aiPhotoCheck").isHidden();
  const aiHeadingVisible = await page.locator("#aiPhotoTitle").isVisible();
  await openAskPlantman(page);
  const photoHelpVisible = await page.locator("#photoHelp").isVisible();
  const photoHelpTitle = await page.locator("#photoHelpTitle").innerText();
  await page.locator("#chatInput").fill("What services do you offer?");
  await page.locator("#chatForm button[type=submit]").click();
  const botReply = await page.locator("#chatLog .bubble.bot").last().innerText();
  await page.locator("#photoHelpFile").setInputFiles(fixtures.jpeg);
  await page.locator("#photoHelpPreviewWrap").waitFor({ state: "visible" });
  const previewShown = await page.locator("#photoHelpPreview").isVisible();
  const fallbackOrShare = (await page.locator("#photoHelpFallback").isVisible())
    || (await page.locator("#photoHelpShareWrap").isVisible());
  const communityHref = await page.locator("#photoHelpCommunity").getAttribute("href");
  const links = await visibleLinkTexts(page);
  const hasSitemap = links.some((text) => /^sitemap$/i.test(text));
  const hasNurseryGuide = links.some((text) => /nursery plant tag guide/i.test(text));
  const overflowOff = await noHorizontalOverflow(page);
  const flagOffOk = aiHidden
    && !aiHeadingVisible
    && photoHelpVisible
    && photoHelpTitle === "Plant photo help"
    && /landscaping/i.test(botReply)
    && previewShown
    && fallbackOrShare
    && communityHref === COMMUNITY_URL
    && !hasSitemap
    && !hasNurseryGuide
    && overflowOff
    && consoleErrors.length === 0;
  record(
    results,
    viewport.name,
    "Flag OFF: AI hidden; Ask Plantman and WhatsApp photo help work; no Sitemap/Nursery links",
    flagOffOk,
    JSON.stringify({
      aiHidden,
      aiHeadingVisible,
      photoHelpVisible,
      botReply: botReply.slice(0, 80),
      previewShown,
      fallbackOrShare,
      communityHref,
      hasSitemap,
      hasNurseryGuide,
      overflowOff,
      consoleErrors
    })
  );
  await closePanel(page);

  // 2. Flag ON + consent gate
  consoleErrors.length = 0;
  await page.goto(`${origin}/?ai_preview=1&ai_api=${encodeURIComponent(apiBase)}`, { waitUntil: "domcontentloaded" });
  await openAskPlantman(page);
  const aiVisible = await page.locator("#aiPhotoCheck").isVisible();
  const helpStillVisible = await page.locator("#photoHelp").isVisible();
  const privacy = await page.locator("#aiPrivacyNotice").innerText();
  const submitDisabledInitially = await page.locator("#aiPhotoSubmit").isDisabled();
  await page.locator("#aiPhotoFile").setInputFiles(fixtures.jpeg);
  await page.locator("#aiPhotoPreviewWrap").waitFor({ state: "visible" });
  const submitDisabledWithoutConsent = await page.locator("#aiPhotoSubmit").isDisabled();
  await page.locator("#aiPhotoConsent").check();
  const submitEnabled = await page.locator("#aiPhotoSubmit").isEnabled();
  await page.locator("#aiPhotoConsent").uncheck();
  const submitDisabledAfterUntick = await page.locator("#aiPhotoSubmit").isDisabled();
  const beside = await page.evaluate(() => {
    const help = document.getElementById("photoHelp").getBoundingClientRect();
    const ai = document.getElementById("aiPhotoCheck").getBoundingClientRect();
    const sameRow = Math.abs(help.top - ai.top) < 24 && ai.left >= help.right - 4;
    const stacked = ai.top >= help.bottom - 4;
    return { sameRow, stacked, helpTop: help.top, aiTop: ai.top, helpRight: help.right, aiLeft: ai.left };
  });
  const besideOk = viewport.width >= 900 ? beside.sameRow : (beside.stacked || beside.sameRow);
  const flagOnOk = aiVisible
    && helpStillVisible
    && /Data Protection Act, 2021/.test(privacy)
    && submitDisabledInitially
    && submitDisabledWithoutConsent
    && submitEnabled
    && submitDisabledAfterUntick
    && besideOk;
  record(
    results,
    viewport.name,
    "Flag ON: AI photo check beside WhatsApp help; consent blocks submit until ticked",
    flagOnOk,
    JSON.stringify({
      aiVisible,
      helpStillVisible,
      submitDisabledInitially,
      submitDisabledWithoutConsent,
      submitEnabled,
      submitDisabledAfterUntick,
      beside
    })
  );

  // invalid file type
  await page.locator("#aiPhotoFile").setInputFiles(fixtures.gif);
  const invalidError = await page.locator("#aiPhotoError").innerText();
  record(
    results,
    viewport.name,
    "Flag ON: non JPEG/PNG/WebP shows a friendly validation error",
    /JPEG, PNG, or WebP/i.test(invalidError),
    invalidError
  );

  async function runHappy(mode, radioValue, expectedBits) {
    consoleErrors.length = 0;
    await page.goto(`${origin}/?ai_preview=1&ai_api=${encodeURIComponent(apiBase)}`, { waitUntil: "domcontentloaded" });
    await openAskPlantman(page);
    await page.locator(`input[name="aiPhotoMode"][value="${radioValue}"]`).check();
    await page.locator("#aiPhotoConsent").check();
    await page.locator("#aiPhotoFile").setInputFiles(fixtures.jpeg);
    await page.locator("#aiPhotoPreviewWrap").waitFor({ state: "visible" });
    await page.locator("#aiPhotoSubmit").click();
    await page.locator("#aiPhotoResult").waitFor({ state: "visible" });
    const resultText = await page.locator("#aiPhotoResult").innerText();
    const badge = await page.locator("#aiPhotoResult .ai-badge").innerText();
    const talkCount = await page.locator("#aiPhotoResult a.btn", { hasText: "Talk to our team on WhatsApp" }).count();
    const talkHref = talkCount === 1
      ? await page.locator("#aiPhotoResult a.btn", { hasText: "Talk to our team on WhatsApp" }).getAttribute("href")
      : "";
    const overflow = await noHorizontalOverflow(page);
    const bitsOk = expectedBits.every((bit) => resultText.includes(bit));
    const ok = badge === "Automated guidance" && bitsOk && talkCount === 1 && talkHref === COMMUNITY_URL && overflow && consoleErrors.length === 0;
    record(
      results,
      viewport.name,
      `Happy path: ${mode} renders structured guidance + Automated guidance`,
      ok,
      JSON.stringify({ badge, bitsOk, talkCount, talkHref, overflow, consoleErrors, snippet: resultText.slice(0, 180) })
    );
  }

  await runHappy("Identify", "identify", ["Bougainvillea", "Soil", "Watering", "Light", "Lusaka seasonal note"]);
  await runHappy("Health", "health", ["Yellowing lower leaves", "Practical actions", "Bougainvillea"]);
  await runHappy("Design", "design", ["Shaded courtyard planter", "Biophilic Design", "Start an enquiry"]);

  async function runFallback(label, url, note) {
    consoleErrors.length = 0;
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await openAskPlantman(page);
    await page.locator("#aiPhotoConsent").check();
    await page.locator("#aiPhotoFile").setInputFiles(fixtures.jpeg);
    await page.locator("#aiPhotoPreviewWrap").waitFor({ state: "visible" });
    if (note) await page.locator("#aiPhotoNote").fill(note);
    await page.locator("#aiPhotoSubmit").click();
    await page.locator("#aiPhotoResult").waitFor({ state: "visible" });
    const resultText = await page.locator("#aiPhotoResult").innerText();
    const talk = page.locator("#aiPhotoResult a.btn", { hasText: "Talk to our team on WhatsApp" });
    const talkCount = await talk.count();
    const talkHref = talkCount === 1 ? await talk.getAttribute("href") : "";
    const helpLink = page.locator("#aiPhotoResult a", { hasText: "Open the free WhatsApp Community photo help" });
    const helpCount = await helpLink.count();
    const helpHref = helpCount === 1 ? await helpLink.getAttribute("href") : "";
    const highlighted = await page.locator("#aiPhotoResult .ai-fallback").count();
    const overflow = await noHorizontalOverflow(page);
    const ok = talkCount === 1 && talkHref === COMMUNITY_URL && helpCount === 1 && helpHref === COMMUNITY_URL && highlighted > 0 && /WhatsApp/i.test(resultText) && overflow;
    record(
      results,
      viewport.name,
      label,
      ok,
      JSON.stringify({ talkCount, talkHref, helpCount, helpHref, highlighted, overflow, consoleErrors, snippet: resultText.slice(0, 200) })
    );
  }

  await runFallback(
    "Fallback: low-confidence response highlights WhatsApp Community",
    `${origin}/?ai_preview=1&ai_api=${encodeURIComponent(apiBase)}`,
    "low-confidence"
  );
  await runFallback(
    "Fallback: 429 rate-limit/cap highlights WhatsApp Community",
    `${origin}/?ai_preview=1&ai_api=${encodeURIComponent(apiBase)}`,
    "rate-limit"
  );
  await runFallback(
    "Fallback: network error highlights WhatsApp Community",
    `${origin}/?ai_preview=1&ai_api=${encodeURIComponent("http://127.0.0.1:59999")}`,
    ""
  );

  // 5. Enquiry wizard + WhatsApp photo help regression
  consoleErrors.length = 0;
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await page.locator('button[data-open="enquiryWizard"]').first().click();
  await page.locator("#enquiryWizard.is-open").waitFor();
  await page.locator('input[name="wizardService"][value="biophilic"]').check();
  await page.locator("#wizardNextBtn").click();
  await page.locator("#wizardLocation").fill("Kabulonga");
  await page.locator("#wizardNextBtn").click();
  await page.locator("#wizardName").fill("Test Visitor");
  await page.locator("#wizardNextBtn").click();
  const reviewVisible = await page.locator("#wizardStep4").isVisible();
  const summaryText = await page.locator("#wizardSummary").innerText();
  const wizardLink = await page.locator("#wizardCommunityLink").getAttribute("href");
  const continueHidden = await page.locator("#wizardNextBtn").isHidden();
  await closePanel(page);
  await openAskPlantman(page);
  await page.locator("#photoHelpFile").setInputFiles(fixtures.jpeg);
  await page.locator("#photoHelpPreviewWrap").waitFor({ state: "visible" });
  const helpPreview = await page.locator("#photoHelpPreview").isVisible();
  await page.locator("#photoHelpRemove").click();
  const helpCleared = await page.locator("#photoHelpPreviewWrap").isHidden();
  const overflowEnd = await noHorizontalOverflow(page);
  const regressionOk = reviewVisible
    && /Biophilic/i.test(summaryText)
    && /Kabulonga/.test(summaryText)
    && /Test Visitor/.test(summaryText)
    && wizardLink === COMMUNITY_URL
    && continueHidden
    && helpPreview
    && helpCleared
    && overflowEnd
    && consoleErrors.length === 0;
  record(
    results,
    viewport.name,
    "Regression: enquiry wizard and free WhatsApp photo help still work",
    regressionOk,
    JSON.stringify({
      reviewVisible,
      summaryHasBiophilic: /Biophilic/i.test(summaryText),
      wizardLink,
      continueHidden,
      helpPreview,
      helpCleared,
      overflowEnd,
      consoleErrors
    })
  );

  await context.close();
}

async function main() {
  const fixturesDir = join(ROOT, "tests", "fixtures");
  mkdirSync(fixturesDir, { recursive: true });
  const fixtures = {
    jpeg: join(fixturesDir, "plant.jpg"),
    gif: join(fixturesDir, "plant.gif")
  };
  const jpegGen = spawnSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=0x2e7d32:s=640x480", "-frames:v", "1", "-update", "1", fixtures.jpeg], { encoding: "utf8" });
  const gifGen = spawnSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=red:s=32x32", "-frames:v", "1", fixtures.gif], { encoding: "utf8" });
  if (jpegGen.status !== 0 || gifGen.status !== 0 || !existsSync(fixtures.jpeg) || !existsSync(fixtures.gif)) {
    throw new Error("Could not generate test images with ffmpeg.");
  }

  const site = await startStaticServer();
  const api = await startMockApi(0);
  const launchOptions = { headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] };
  if (existsSync("/usr/bin/google-chrome")) launchOptions.executablePath = "/usr/bin/google-chrome";
  const browser = await chromium.launch(launchOptions);
  const results = [];
  try {
    for (const viewport of VIEWPORTS) {
      await runViewport(browser, site.port, api.port, viewport, fixtures, results);
    }
  } finally {
    await browser.close();
    site.server.close();
    api.server.close();
  }

  const failed = results.filter((item) => !item.ok);
  console.log("\n=== Exact test results ===");
  for (const item of results) {
    console.log(`${item.ok ? "PASS" : "FAIL"} | ${item.viewport} | ${item.name}`);
  }
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
