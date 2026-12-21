Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms, System.Drawing
# Clicks the first button with one of the names in any window; prints its name, or nothing after the timeout.
function Click-Button([string[]]$Names, [int]$Seconds) {
  $end = (Get-Date).AddSeconds($Seconds)
  $type = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)
  while ((Get-Date) -lt $end) {
    $wins = [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($w in $wins) {
      # Web content has buttons too; only native dialogs and installers are wanted here.
      if ($w.Current.ClassName -in 'Shell_TrayWnd', 'Progman') { continue }
      foreach ($scope in @($w) + @($w.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition))) {
        if ($scope.Current.ClassName -like 'Chrome*' -or $scope.Current.ClassName -like 'WRY*') { continue }
        if ($scope.Current.ControlType -eq [System.Windows.Automation.ControlType]::TitleBar) { continue }
        $depth = if ($scope -eq $w) { 'Children' } else { 'Descendants' }
        foreach ($b in $scope.FindAll($depth, $type)) {
          if ($Names -contains $b.Current.Name.Trim() -and $b.Current.IsEnabled) {
            $name = $b.Current.Name # the dialog may be gone after the click
            try { $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); return $name } catch { }
          }
        }
      }
    }
    Start-Sleep -Milliseconds 400
  }
}
function Shot([string]$Path) {
  $r = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $b = New-Object System.Drawing.Bitmap $r.Width, $r.Height
  [System.Drawing.Graphics]::FromImage($b).CopyFromScreen($r.Location, [System.Drawing.Point]::Empty, $r.Size)
  $b.Save($Path)
}
function Windows-List { [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { "$($_.Current.ProcessId) [$($_.Current.ClassName)] $($_.Current.Name)" } }

function Setup-Processes { Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'uninstall|Un_|Keeb|msiexec' -and $_.Name -notmatch 'pwsh|node|msedge' } | ForEach-Object { "[proc $($_.ProcessId)] $($_.CommandLine)" } }
