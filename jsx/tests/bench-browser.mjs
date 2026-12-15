//@ts-nocheck
/**
 * Run the JSX benchmarks in headless Chromium.
 *   -n, --runs <number>     Measured suite runs (default: 1)
 *   -w, --warmups <number>  Full warmup runs to discard (default: 10)
 *   -f, --file <path>       CSV file to save/compare results
 *   --self                 Benchmark only Slimlib JSX in both scheduler modes
 */

import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';
import { chromium } from 'playwright';

// Parse CSV into Map<test, Map<lib, {mean, variance, n}>>
function parseCSV(content) {
    const lines = content.trim().split('\n');
    if (lines.length < 2) return new Map();
    const header = lines[0].split(',');
    const fwNames = header
        .slice(1)
        .filter((_, i) => i % 3 === 0)
        .map(n => n.replace('_mean', ''));
    const data = new Map();
    for (let i = 1; i < lines.length; i++) {
        const cols = lines[i].split(',');
        const testName = cols[0];
        const testData = new Map();
        for (let j = 0; j < fwNames.length; j++) {
            const meanVal = parseFloat(cols[1 + j * 3]) || 0;
            const varVal = parseFloat(cols[2 + j * 3]) || 0;
            const nVal = parseInt(cols[3 + j * 3], 10) || 0;
            testData.set(fwNames[j], { mean: meanVal, variance: varVal, n: nVal });
        }
        data.set(testName, testData);
    }
    return data;
}

// Welch's t-test approximation, alpha=0.05 two-tailed.
function isSignificant(m1, v1, n1, m2, v2, n2) {
    if (n1 < 2 || n2 < 2) return false;
    if (v1 === 0 && v2 === 0) return m1 !== m2;
    const se = Math.sqrt(v1 / n1 + v2 / n2);
    if (se === 0) return m1 !== m2;
    const t = Math.abs(m1 - m2) / se;
    const num = (v1 / n1 + v2 / n2) ** 2;
    const denom = (v1 / n1) ** 2 / (n1 - 1) + (v2 / n2) ** 2 / (n2 - 1);
    const df = denom > 0 ? num / denom : 1;
    const z = 1.96;
    const tCrit = z + (z * z * z + z) / (4 * df);
    return t > tCrit;
}

const { values: args } = parseArgs({
    options: {
        runs: { type: 'string', short: 'n', default: '1' },
        warmups: { type: 'string', short: 'w', default: '10' },
        file: { type: 'string', short: 'f' },
        self: { type: 'boolean' },
    },
});

function parseCount(value, label, min) {
    const count = Number(value);
    if (!value.trim() || !Number.isSafeInteger(count) || count < min) {
        throw new RangeError(`${label} must be a safe integer of at least ${min}.`);
    }
    return count;
}

const runs = parseCount(args.runs, 'Measured run count', 1);
const warmups = parseCount(args.warmups, 'Warmup count', 0);
const selfOnly = args.self === true;
const csvPath = args.file
    ? resolve(args.file)
    : fileURLToPath(new URL(selfOnly ? '../results-self.csv' : '../results.csv', import.meta.url));

console.log(`[bench] ${warmups} warmup runs, ${runs} measured runs`);
const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./benchmark-rendering.mjs', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    define: { BENCH_SELF_ONLY: JSON.stringify(selfOnly) },
    sourcemap: 'inline',
    logLevel: 'warning',
    plugins: selfOnly ? [] : [(await import('esbuild-svelte')).default({ compilerOptions: { runes: true } })],
});

// Cross-origin isolation gives Chromium finer performance.now() resolution.
const isolationHeaders = {
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
};

const server = createServer((req, res) => {
    switch (req.url) {
        case '/':
            res.writeHead(200, { ...isolationHeaders, 'content-type': 'text/html; charset=utf-8' });
            res.end('<!doctype html><meta charset="utf-8"><title>JSX benchmark</title><body>');
            break;
        case '/bundle.mjs':
            res.writeHead(200, { ...isolationHeaders, 'content-type': 'text/javascript; charset=utf-8' });
            res.end(outputFiles[0].contents);
            break;
        case '/favicon.ico':
            res.writeHead(204).end();
            break;
        default:
            res.writeHead(404).end();
    }
});

await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
});

let browser;
let timeout;
let csv;
try {
    browser = await chromium.launch({ headless: true, args: ['--js-flags=--expose-gc'] });
    const page = await browser.newPage();
    page.on('console', message => console.log(message.text()));
    page.on('pageerror', error => console.error(error));

    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    csv = await Promise.race([
        page.evaluate(async config => {
            if (!globalThis.crossOriginIsolated) throw new Error('Expected a high-resolution benchmark clock');
            const { runBenchmarks } = await import('/bundle.mjs');
            return runBenchmarks(config);
        }, { runs, warmups }),
        new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Benchmark did not complete within 15 minutes')), 15 * 60_000);
        }),
    ]);
} finally {
    clearTimeout(timeout);
    try {
        await browser?.close();
    } finally {
        server.close();
    }
}

const currentData = parseCSV(csv);
if (existsSync(csvPath)) {
    const existingData = parseCSV(await readFile(csvPath, 'utf8'));
    console.log('Statistically Significant Changes');

    let hasSignificantChanges = false;
    for (const [testName, testStats] of currentData) {
        const existingTest = existingData.get(testName);
        if (!existingTest) {
            console.log(`  NEW: ${testName}`);
            hasSignificantChanges = true;
            continue;
        }
        for (const [fwName, cur] of testStats) {
            const prev = existingTest.get(fwName);
            if (!prev || !isSignificant(cur.mean, cur.variance, cur.n, prev.mean, prev.variance, prev.n)) continue;
            hasSignificantChanges = true;
            const diff = cur.mean - prev.mean;
            const pct = prev.mean === 0 ? 'N/A' : `${((diff / prev.mean) * 100).toFixed(1)}%`;
            const direction = diff > 0 ? 'SLOWER' : 'FASTER';
            console.log(`  ${direction}: ${testName} [${fwName}]: ${prev.mean.toFixed(4)} -> ${cur.mean.toFixed(4)} ms (${pct})`);
        }
    }
    if (!hasSignificantChanges) console.log('  No statistically significant changes detected.');
    console.log(`[bench] Compared with ${csvPath}`);
} else {
    console.log('Mean time per iteration (ms)');
    console.table(Object.fromEntries(
        [...currentData].map(([test, stats]) => [
            test,
            Object.fromEntries([...stats].filter(([, result]) => result.n > 0).map(([lib, result]) => [lib, result.mean])),
        ])
    ));
    await writeFile(csvPath, csv);
    console.log(`[bench] Wrote ${csvPath}`);
}
