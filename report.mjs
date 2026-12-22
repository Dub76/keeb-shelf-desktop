// Reports with the current filters: Excel through the real save dialog, print without opening the printer.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { check, click, finish, manifest, ps, seed, shot, start, wait } from "./lib.mjs";
try {
  execFileSync(process.argv[2], ["/S"]);
  seed(manifest([{ id: "b1", name: "Alpha", status: "sold" }, { id: "b2", name: "Beta" }]));
  const app = await start(); await app.until(`document.body.textContent.includes("Beta")`);
  await app.js(`(() => { const s = document.querySelector('[data-filter="status"]'); s.value = "sold"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`); await wait(300);
  check("list filtered", (await app.js(`document.querySelectorAll("#items [data-id]").length`)) === 1);
  const xlsx = resolve("bericht.xlsx");
  await app.js(`document.querySelector('[data-action="report-xlsx"]').click()`); await wait(300); shot("dialog");
  await app.js(`document.querySelector('#report-scope button[value="ok"]').click()`);
  check("save dialog", ps(`Save-As '${xlsx}'`) === "saved");
  await wait(1500); const said = ps("Dialog-Text"); console.log(said);
  check("message names the file", said.includes("bericht.xlsx"), said);
  check("message after saving", click("OK", 20) === "OK");
  check("Excel file written", existsSync(xlsx));
  const out = resolve("x"); mkdirSync(out, { recursive: true }); ps(`Copy-Item '${xlsx}' '${out}\\b.zip'; Expand-Archive -Force '${out}\\b.zip' '${out}'`);
  const summary = readFileSync(join(out, "xl", "worksheets", "sheet1.xml"), "utf8"), boards = readFileSync(join(out, "xl", "worksheets", "sheet2.xml"), "utf8");
  check("summary names the filter", summary.includes("Angewendet") && summary.includes("Status: Verkauft"));
  check("only the filtered board", boards.includes("Alpha") && !boards.includes("Beta"));
  // The real print dialog opens; while it is open the page may not answer, so every call has a time limit.
  const within = (p, s = 10) => Promise.race([p, wait(s * 1000).then(() => "timeout")]);
  await app.js(`document.querySelector('[data-action="report-print"]').click()`); await wait(300);
  await app.js(`setTimeout(() => { document.querySelector('#report-scope input[name="images"]').click(); document.querySelector('#report-scope button[value="ok"]').click(); }, 0)`); await wait(4000);
  shot("print"); console.log(ps("Windows-List"));
  // The page does not answer while the print dialog is open: close it first, then read what was printed.
  ps("[System.Windows.Forms.SendKeys]::SendWait('{ESC}')"); await wait(2000);
  check("print without photos", await within(app.js(`(() => { const p = document.querySelector("#print"); return p.textContent.includes("Filter: Status: Verkauft") && !p.querySelector("th.photo"); })()`)) === true);
  check("app answers after the print dialog", await within(app.js("1 + 1")) === 2);
  await app.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
