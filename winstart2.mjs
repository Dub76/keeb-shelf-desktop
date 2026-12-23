// Time from start to a visible window on a new machine, then repeated starts with fresh and kept WebView2 data.
// winstart5 and 6 measure the published 0.11.3 for comparison.
import { execFileSync } from "node:child_process";
import { existsSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { check, exe, finish, installed, launch, manifest, ps, running, seed, shot, wait } from "./lib.mjs";
const page = () => fetch("http://127.0.0.1:9222/json", { signal: AbortSignal.timeout(2000) }).then((r) => r.json()).then((l) => l.some((t) => t.type === "page")).catch(() => false);
const details = () => ps(`Get-Process | Where-Object { $_.Path -eq '${exe()}' -or $_.Name -eq 'msedgewebview2' } | ForEach-Object { "$($_.Name) $($_.Id) cpu=$($_.CPU) threads=$($_.Threads.Count) responding=$($_.Responding) window='$($_.MainWindowTitle)'" }; "load: $((Get-CimInstance Win32_Processor).LoadPercentage)"; Get-Process | Sort-Object CPU -Descending | Select-Object -First 6 | ForEach-Object { "top $($_.Name) $($_.CPU)" }; Get-WinEvent -FilterHashtable @{LogName='Application';Level=1,2;StartTime=(Get-Date).AddMinutes(-8)} -ErrorAction SilentlyContinue | Select-Object -First 5 | ForEach-Object { "event $($_.ProviderName): $($_.Message.Substring(0, [Math]::Min(300, $_.Message.Length)))" }`);
try {
  let file = process.argv[2];
  if (/winstart[56]/.test(basename(process.argv[1]))) {
    file = resolve("old-setup.exe");
    writeFileSync(file, Buffer.from(await (await fetch("https://github.com/Dub76/keeb-shelf-desktop/releases/download/desktop-v0.11.3/Keeb.Shelf_0.11.3_x64-setup.exe")).arrayBuffer()));
  }
  execFileSync(file, ["/S"]); console.log("version", installed()[0]?.DisplayVersion);
  seed(manifest([{ id: "b1", name: "Alpha" }]));
  const web = join(process.env.LOCALAPPDATA, "de.r3d42.KeyboardManagerDesktop", "EBWebView");
  const end = Date.now() + 330000;
  for (let n = 1; n <= 14 && Date.now() < end; n++) {
    const fresh = n % 2 === 1;
    if (n > 1 && fresh && existsSync(web)) renameSync(web, `${web}.old${n}`);
    const t0 = Date.now(), limit = n === 1 ? 240000 : 60000; let up = false, told = false;
    launch();
    while (!up && Date.now() - t0 < limit) {
      await wait(250); up = await page();
      if (!up && !told && Date.now() - t0 > 30000) { told = true; console.log(`start ${n}: no page after 30 s\n${details()}`); shot(`slow-${n}`); }
    }
    const s = (Date.now() - t0) / 1000;
    check(`start ${n} (${fresh ? "fresh" : "kept"})`, up && s < 30, `${up ? s.toFixed(1) + " s" : "no page in " + limit / 1000 + " s"}, running ${running()}`);
    ps(`Get-Process | Where-Object Path -eq '${exe()}' | Stop-Process -Force`); await wait(2500);
  }
} catch (e) { check("no exception", false, String(e.stack ?? e)); }
finish();
