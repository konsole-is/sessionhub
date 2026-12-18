; electron-builder includes this file in the Windows installer and uninstaller.

; electron-builder takes the folder name of a per-user installation from the npm package,
; which gives "@sessionhubdesktop".
!undef APP_FILENAME
!define APP_FILENAME "${PRODUCT_FILENAME}"

; electron-builder leaves these two out when customCheckAppRunning exists, and
; _CHECK_APP_RUNNING uses them.
!include "getProcessInfo.nsh"
Var pid

; Gives 0 when a program of the installation folder runs. FIND_PROCESS of electron-builder
; misses a single process, such as the daemon alone: Windows PowerShell gives one CimInstance
; no Count.
!macro findInstalledProcess _RETURN
  ${if} $IsPowerShellAvailable == 0
    nsExec::Exec `"$PowerShellPath" -NoProfile -NonInteractive -C "if (@(Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR\', 'CurrentCultureIgnoreCase')}).Count -gt 0) { exit 0 } else { exit 1 }"`
    Pop ${_RETURN}
  ${else}
    !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" ${_RETURN}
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
      !insertmacro KILL_PROCESS "${APP_EXECUTABLE_FILENAME}" 1
      Sleep 1000
    ${endIf}
  ${endIf}
  !insertmacro _CHECK_APP_RUNNING
!macroend
