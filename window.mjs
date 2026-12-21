// The window fits the screen on first start and keeps its size and position.
import { execFileSync } from "node:child_process";
import { check, exe, finish, manifest, ps, seed, shot, start, wait } from "./lib.mjs";
const native = `Add-Type 'using System; using System.Runtime.InteropServices; public struct R { public int L, T, Ri, B; } public class W { [DllImport(\\"user32.dll\\")] public static extern bool GetWindowRect(IntPtr h, out R r); [DllImport(\\"user32.dll\\")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int g, bool p); }'.Replace('\\"', '"'); $h = (Get-Process | Where-Object Path -eq '${"$EXE"}').MainWindowHandle;`;
const run = (code) => ps(native.replace("$EXE", exe()) + code);
const rect = () => run(`$r = New-Object R; [void][W]::GetWindowRect($h, [ref]$r); "$($r.L) $($r.T) $($r.Ri) $($r.B)"`).split(" ").map(Number);
try {
  execFileSync(process.argv[2], ["/S"]); seed(manifest([{ id: "b1", name: "Testboard" }]));
  const app = await start(); await wait(1000);
  const [sw, sh] = ps(`$s = [System.Windows.Forms.SystemInformation]::PrimaryMonitorSize; "$($s.Width) $($s.Height)"`).split(" ").map(Number);
  const first = rect(); shot("first");
  check("fits the screen on first start", first[2] - first[0] <= sw + 16 && first[3] - first[1] <= sh + 16, { screen: [sw, sh], first });
  run(`[void][W]::MoveWindow($h, 40, 20, 980, 700, $true)`); await wait(1000);
  const moved = rect(); await app.close();
  const again = await start(); await wait(1000);
  const later = rect(); shot("later");
  check("size and position kept", later.every((v, i) => Math.abs(v - moved[i]) <= 2), { moved, later });
  await again.close();
} catch (e) { check("no exception", false, String(e.stack ?? e)); try { shot("error"); console.log(ps("Windows-List")); } catch {} }
finish();
