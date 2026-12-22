// Restoring a backup: the native question names the content, a damaged backup is refused.
import { execFileSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { check, click, finish, manifest, ps, seed, shot, start, stored, wait } from "./lib.mjs";
try {
  execFileSync(process.argv[2], ["/S"]);
  seed(manifest([{ id: "b1", name: "Alpha" }, { id: "b2", name: "Beta" }]));
  const app = await start(); await app.until(`document.body.textContent.includes("Beta")`);
  const zip = resolve("two.zip"); await app.invoke("export_zip", { dest: zip });
  await app.invoke("save", { manifest: { ...(await app.invoke("load")), boards: [] } });
  // The page keeps restoreBackup private, so the test goes through the file dialog: answer it with the path.
  const viaImport = async (path) => {
    await app.js(`document.querySelector('[data-action="import"]').click()`);
    check("open dialog", ps(`Save-As '${path}'`) === "saved"); await wait(1500);
  };
  await viaImport(zip);
  const text = ps("Dialog-Text"); console.log(text); shot("question");
  check("question names the content", text.includes("two.zip") && text.includes("Inhalt: 2 Keyboards") && text.includes("ersetzt"));
  check("restore confirmed", click("Importieren") === "Importieren"); await wait(1500);
  shot("done");
  const done = ps(`foreach ($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Descendants', (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')))) { ($w.FindAll('Descendants', [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name }) -join "|" }`);
  console.log(JSON.stringify(done));
  check("names the kept collection", done.includes("Ordner „Backups“") && done.includes("Vorherigen Bestand zeigen"), done);
  check("success message", click("OK", 20) === "OK");
  check("collection restored", stored().boards.length === 2);
  const bad = resolve("bad.zip"); copyFileSync(zip, bad); writeFileSync(bad, Buffer.from("PK\u0005\u0006" + "\0".repeat(18)));
  await viaImport(bad);
  const error = ps("Dialog-Text"); shot("damaged");
  check("damaged backup refused before asking", /wiederhergestellt werden/.test(error) && !error.includes("ersetzt"), error);
  click("OK", 10); await wait(500);
  check("collection unchanged", stored().boards.length === 2);
  await app.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
