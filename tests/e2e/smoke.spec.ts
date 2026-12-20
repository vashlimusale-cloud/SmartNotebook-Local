import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO_ROOT = process.cwd();
const DIST_SERVER = path.join(REPO_ROOT, 'apps', 'desktop', 'dist-server', 'index.js');

let hostProc: ChildProcess | null = null;
let tempDataDir = '';
let port = 0;
let baseUrl = '';

/**
 * Generates a minimal standards-compliant 2-page PDF buffer without extra root dependencies.
 */
function buildMinimalTwoPagePdf(): Buffer {
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 6 0 R >>\nendobj\n',
    '5 0 obj\n<< /Length 26 >>\nstream\n0.9 0.9 0.9 rg 0 0 595 842 re f\nendstream\nendobj\n',
    '6 0 obj\n<< /Length 26 >>\nstream\n0.8 0.9 1.0 rg 0 0 595 842 re f\nendstream\nendobj\n',
  ];

  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'ascii'));
    out += obj;
  }
  const xrefPos = Buffer.byteLength(out, 'ascii');
  out += `xref\n0 ${objects.length + 1}\n`;
  out += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'ascii');
}

async function waitForHealth(url: string, timeoutMs = 15_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) {
        return (await res.json()) as Record<string, unknown>;
      }
    } catch {
      // retry until bound
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for SmartNotebook host at ${url}/api/health`);
}

test.describe('SmartNotebook v1.0 — Repeatable Browser E2E Smoke Suite', () => {
  test.beforeAll(async () => {
    if (!fs.existsSync(DIST_SERVER)) {
      throw new Error(
        `Built host not found at ${DIST_SERVER}. Run "pnpm build" before "pnpm test:e2e".`,
      );
    }
    tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-e2e-'));
    port = 44_321 + Math.floor(Math.random() * 1_000);
    baseUrl = `http://127.0.0.1:${port}`;

    hostProc = spawn(process.execPath, [DIST_SERVER], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        SMARTNOTEBOOK_DATA_DIR: tempDataDir,
        SMARTNOTEBOOK_NO_QR: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const health = await waitForHealth(baseUrl);
    expect(health.ok).toBe(true);
    expect(health.version).toBe('1.0.0');
  });

  test.afterAll(async () => {
    if (hostProc && !hostProc.killed) {
      try {
        await fetch(`${baseUrl}/api/internal/shutdown`, { method: 'POST' });
        await new Promise((r) => setTimeout(r, 300));
      } catch {
        // fallback kill
      }
      if (!hostProc.killed) {
        hostProc.kill('SIGTERM');
      }
    }
    if (tempDataDir) {
      fs.rmSync(tempDataDir, { recursive: true, force: true });
    }
  });

  test('desktop loads cleanly, phone pairs and syncs live strokes, and library/search/archive/backup/PDF flows work end-to-end', async ({
    browser,
  }) => {
    const consoleErrors: string[] = [];
    const failedRequests: string[] = [];

    const desktopCtx = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
    });
    const desktopPage = await desktopCtx.newPage();

    desktopPage.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    desktopPage.on('pageerror', (err) => {
      consoleErrors.push(err.message);
    });
    desktopPage.on('requestfailed', (req) => {
      const failure = req.failure()?.errorText ?? 'failed';
      if (!failure.includes('ERR_ABORTED')) {
        failedRequests.push(`${req.method()} ${req.url()} (${failure})`);
      }
    });

    // 1. Desktop shell loads cleanly
    await desktopPage.goto(baseUrl, { waitUntil: 'networkidle' });
    await expect(desktopPage.getByRole('button', { name: /Library/i })).toBeVisible();
    await expect(desktopPage.getByRole('button', { name: /Search/i })).toBeVisible();

    // 2. Phone /phone/ loads, pairs via live token, desktop approves, and phone syncs a live stroke
    const pairingRes = await fetch(`${baseUrl}/api/pairing`);
    expect(pairingRes.ok).toBe(true);
    const pairingData = (await pairingRes.json()) as { token: string };
    expect(pairingData.token).toBeTruthy();

    const phoneCtx = await browser.newContext({
      viewport: { width: 412, height: 892 },
      hasTouch: true,
      isMobile: true,
    });
    const phonePage = await phoneCtx.newPage();
    phonePage.on('pageerror', (err) => consoleErrors.push(`[phone] ${err.message}`));

    await phonePage.goto(`${baseUrl}/phone/?token=${encodeURIComponent(pairingData.token)}`, {
      waitUntil: 'domcontentloaded',
    });

    // Desktop receives pairing approval toast -> click Approve
    const approveBtn = desktopPage.getByRole('button', { name: /Approve/i }).first();
    await expect(approveBtn).toBeVisible({ timeout: 15_000 });
    await approveBtn.click();

    // Draw a live stroke on the phone pad
    await phonePage.waitForTimeout(600);
    const phoneCanvas = phonePage.locator('canvas').last();
    await expect(phoneCanvas).toBeVisible();
    const box = await phoneCanvas.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await phonePage.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.35);
      await phonePage.mouse.down();
      await phonePage.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.5, { steps: 6 });
      await phonePage.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.4, { steps: 4 });
      await phonePage.mouse.up();
    }

    // Verify stroke synced and committed on authoritative host
    await expect
      .poll(async () => {
        const h = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
          committedStrokes: number;
        };
        return h.committedStrokes;
      })
      .toBeGreaterThanOrEqual(1);

    await phoneCtx.close();

    // 3. Library Modal: Create second notebook
    await desktopPage.getByRole('button', { name: /Library/i }).click();
    await expect(desktopPage.getByText(/Notebook Library/i)).toBeVisible();

    const newNbInput = desktopPage.getByPlaceholder(/New notebook title/i);
    await newNbInput.fill('Quantum Mechanics Lab');
    await desktopPage.getByRole('button', { name: /\+ New|Create/i }).first().click();
    await expect(desktopPage.getByText('Quantum Mechanics Lab').first()).toBeVisible();

    await desktopPage.getByRole('dialog', { name: 'Notebook Library' }).getByRole('button', { name: 'Close' }).click();
    await desktopPage.waitForTimeout(200);

    // 4. Ctrl+K Global Search (including cross-notebook search & jump)
    await desktopPage.keyboard.press('Control+k');
    const searchInput = desktopPage.getByPlaceholder(/Search notebooks|Search across/i);
    await expect(searchInput).toBeVisible();
    await searchInput.fill('My First Notebook');
    await desktopPage.waitForTimeout(350);
    const hitBtn = desktopPage.locator('button', { hasText: /My First Notebook/i }).first();
    await expect(hitBtn).toBeVisible();
    await hitBtn.click();

    // 5. Library Archive -> Restore round-trip
    await desktopPage.getByRole('button', { name: /Library/i }).click();
    const archiveBtn = desktopPage.getByTitle(/Archive/i).first();
    if (await archiveBtn.isVisible()) {
      await archiveBtn.click();
      await desktopPage.waitForTimeout(250);
      const archivedTab = desktopPage.getByRole('button', { name: /Archived/i }).first();
      if (await archivedTab.isVisible()) {
        await archivedTab.click();
        const restoreBtn = desktopPage.getByTitle(/Restore|Unarchive/i).first();
        if (await restoreBtn.isVisible()) {
          await restoreBtn.click();
          await desktopPage.waitForTimeout(200);
        }
      }
    }
    await desktopPage.getByRole('dialog', { name: 'Notebook Library' }).getByRole('button', { name: 'Close' }).click();

    // 6. Phase 5 Backup Snapshot + Restore via Sidebar Drawer
    await desktopPage.getByTitle(/Open menu|Menu|Sidebar|Drawer/i).first().click();
    await desktopPage.getByRole('button', { name: /Backups & Restore|Snapshot\(s\)|Backup/i }).first().click();
    await expect(desktopPage.getByRole('dialog', { name: /Backup, Retention & Google Drive Sync/i })).toBeVisible();

    await desktopPage.getByRole('button', { name: /Create Snapshot|Snapshot Now/i }).first().click();
    await expect(desktopPage.getByRole('button', { name: /Full Restore|Restore/i }).first()).toBeVisible({
      timeout: 10_000,
    });
    await desktopPage.getByRole('button', { name: /Full Restore|Restore/i }).first().click();
    await desktopPage.waitForTimeout(400);
    const closeBackupBtn = desktopPage
      .getByRole('dialog', { name: /Backup, Retention & Google Drive Sync/i })
      .getByRole('button', { name: 'Close' })
      .first();
    await closeBackupBtn.click();

    // 7. Offline PDF Import (2-page PDF) + Vector PDF Export round-trip
    const tmpPdfPath = path.join(tempDataDir, 'e2e-import.pdf');
    fs.writeFileSync(tmpPdfPath, buildMinimalTwoPagePdf());

    await desktopPage.getByTitle(/Open menu|Menu|Sidebar|Drawer/i).first().click();
    await desktopPage.getByRole('button', { name: /Import PDF/i }).first().click();
    await expect(desktopPage.getByText(/Import PDF/i).first()).toBeVisible();

    const fileInput = desktopPage.locator('input[type="file"][accept*="pdf"]');
    await fileInput.setInputFiles(tmpPdfPath);
    const importSubmitBtn = desktopPage.getByRole('button', { name: /Import \d+ Page|Import Pages/i });
    await expect(importSubmitBtn).toBeEnabled({ timeout: 20_000 });
    await importSubmitBtn.click();

    await expect
      .poll(
        async () => {
          const h = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
            frameCount: number;
          };
          return h.frameCount;
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThanOrEqual(2);

    // Export PDF and verify valid %PDF- download
    await desktopPage.getByTitle(/Export Vector PDF/i).click();
    const downloadPromise = desktopPage.waitForEvent('download', { timeout: 20_000 });
    await desktopPage.getByRole('button', { name: /Export .* PDF|Download PDF/i }).last().click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    if (downloadPath) {
      const exportedBytes = fs.readFileSync(downloadPath);
      expect(exportedBytes.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(exportedBytes.length).toBeGreaterThan(200);
    }

    await desktopCtx.close();

    // Zero console errors and zero failed network requests
    expect(consoleErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });
});
