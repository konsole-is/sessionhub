; electron-builder includes this file in the Windows installer and uninstaller.

; electron-builder takes the folder name of a per-user installation from the npm package,
; which gives "@sessionhubdesktop".
!undef APP_FILENAME
!define APP_FILENAME "${PRODUCT_FILENAME}"

; electron-builder leaves these two out when customCheckAppRunning exists, and
; _CHECK_APP_RUNNING uses them.
!include "getProcessInfo.nsh"
Var pid

; Runs a PowerShell command with $installed, the programs that run from the installation folder.
; FIND_PROCESS and KILL_PROCESS of electron-builder put the folder into the command, which
; fails for a user name with an apostrophe. FIND_PROCESS also misses a single process, such
; as the daemon alone: Windows PowerShell gives one CimInstance no Count.
!macro withInstalledProcesses _COMMAND _RETURN
  StrCpy $R1 "$INSTDIR\"
  System::Call 'kernel32::SetEnvironmentVariable(t "SESSIONHUB_FOLDER", t R1)'
  nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "$$installed = @(Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith($$env:SESSIONHUB_FOLDER, 'CurrentCultureIgnoreCase')}); ${_COMMAND}"`
  Pop ${_RETURN}
!macroend

; Gives 0 when a program of the installation folder runs.
!macro findInstalledProcess _RETURN
  ${if} $IsPowerShellAvailable == 0
    !insertmacro withInstalledProcesses "if ($$installed.Count -gt 0) { exit 0 } else { exit 1 }" ${_RETURN}
  ${else}
    !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" ${_RETURN}
  ${endIf}
!macroend

!macro killInstalledProcesses
  ${if} $IsPowerShellAvailable == 0
    !insertmacro withInstalledProcesses "$$installed | % { Stop-Process -Id $$_.ProcessId -Force }" $R0
  ${else}
    !insertmacro KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 1
  ${endIf}
!macroend

; The daemon runs from the installed files, and Windows cannot replace files in use. The
; question of electron-builder does not say that the agents end with the daemon.
!macro customCheckAppRunning
  !insertmacro IS_POWERSHELL_AVAILABLE
  ; The installer already asked before it runs the uninstaller of the old version.
  ${ifNot} ${isUpdated}
    !insertmacro findInstalledProcess $R0
    ${if} $R0 == 0
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "sessionhub is running.$\n$\nIf you continue, sessionhub stops, and each agent and terminal in it ends. You can open the sessions again later.$\n$\nClick OK to stop sessionhub and continue." /SD IDOK IDOK stopDaemon
      Quit
      stopDaemon:
      nsExec::Exec `"$CmdPath" /C ""$INSTDIR\resources\bin\sessionhub.cmd" daemon stop"`
      Pop $R0
      ; The app and a daemon that did not stop. With no process left, electron-builder does
      ; not ask its own question.
      !insertmacro killInstalledProcesses
      Sleep 1000
    ${endIf}
  ${endIf}
  !insertmacro _CHECK_APP_RUNNING
!macroend
