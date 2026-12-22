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

function Accept-License {
  $c = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::CheckBox)
  foreach ($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition)) {
    if ($w.Current.ClassName -ne 'MsiDialogCloseClass') { continue }
    foreach ($b in $w.FindAll('Descendants', $c)) {
      if ($b.Current.Name -notlike 'I accept*') { continue }
      $p = $b.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
      if ($p.Current.ToggleState -eq 'Off') { $p.Toggle() }
    }
  }
}
# Clicks with the real mouse in the middle of a button.
function Mouse-Click([string]$Name) {
  Add-Type -Name M -Namespace N -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);'
  $n = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $Name)
  foreach ($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition)) {
    if ($w.Current.ClassName -ne '#32770') { continue }
    $b = $w.FindFirst('Descendants', $n); if (-not $b) { continue }
    $r = $b.Current.BoundingRectangle
    [void][N.M]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)); Start-Sleep -Milliseconds 200
    [N.M]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [N.M]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); return $Name
  }
}

# Types a path into the open "Save As" or "Open" dialog and confirms.
function Save-As([string]$Path, [int]$Seconds = 30) {
  $end = (Get-Date).AddSeconds($Seconds)
  $edit = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Edit)
  while ((Get-Date) -lt $end) {
    foreach ($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Descendants', (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')))) {
      $field = $w.FindAll('Descendants', $edit) | Where-Object { $_.Current.AutomationId -in '1001', '1148' } | Select-Object -First 1
      if (-not $field) { continue }
      # Typed like a person: a value set through UI Automation is not always taken over by the dialog.
      # Pasted, because the field's completion can swallow typed characters; confirmed only when the path is complete.
      Set-Clipboard -Value $Path
      $field.SetFocus(); Start-Sleep -Milliseconds 300
      [System.Windows.Forms.SendKeys]::SendWait('^a'); Start-Sleep -Milliseconds 100
      [System.Windows.Forms.SendKeys]::SendWait('^v'); Start-Sleep -Milliseconds 400
      if ($field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value -ne $Path) { continue }
      [System.Windows.Forms.SendKeys]::SendWait('{ENTER}'); return 'saved'
    }
    Start-Sleep -Milliseconds 400
  }
}

# Text of the open message box of the app.
function Dialog-Text {
  $text = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)
  foreach ($w in [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Descendants', (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, '#32770')))) {
    ($w.FindAll('Descendants', $text) | ForEach-Object { $_.Current.Name }) -join "`n"
  }
}
