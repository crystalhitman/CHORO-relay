; Installs Choro Relay for the current user, without administrator rights.
; The installer itself is small: it downloads Electron from its official GitHub page and checks it before use.
; Called by build/installer.mjs with VERSION, ASAR, OUTPUT, PLUGINS, ELECTRON (version) and SHA256 (of Electron's zip).
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include x64.nsh
!addplugindir /x86-unicode "${PLUGINS}"
!define NAME "Choro Relay"
!define EXE "Choro Relay.exe"
!define ID "io.github.chororelay"
!define REMOVE "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ID}"
!define RUN "Software\Microsoft\Windows\CurrentVersion"

Name "${NAME}"
OutFile "${OUTPUT}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
SetCompressor /SOLID lzma
AutoCloseWindow true
ShowInstDetails nevershow
ShowUninstDetails nevershow
BrandingText "${NAME} ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME} Setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey LegalCopyright "Apache-2.0"

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

LangString GETTING ${LANG_ENGLISH} "Downloading (about 151 MB, only the first time)"
LangString NOTGOT ${LANG_ENGLISH} "The download did not work. Check the internet connection. Try again?"
LangString FAILED ${LANG_ENGLISH} "Could not install. Code:"

; Asks a running relay to save and quit, and stops it only if it does not.
!macro STOP_APP
  ${If} ${FileExists} "$INSTDIR\${EXE}"
    ExecWait '"$INSTDIR\${EXE}" --quit'
    Sleep 2500
    nsExec::Exec 'taskkill /F /T /IM "${EXE}"'
    Pop $0
    Sleep 500
  ${EndIf}
!macroend

!macro FAIL CODE
  MessageBox MB_OK|MB_ICONSTOP "$(FAILED) ${CODE}" /SD IDOK
  SetErrorLevel 1
  Quit
!macroend

Section
  ; Electron stays as it is when the installed one has the right version.
  StrCpy $1 ""
  ${If} ${FileExists} "$INSTDIR\${EXE}"
    ClearErrors
    FileOpen $0 "$INSTDIR\version" r
    ${IfNot} ${Errors}
      FileRead $0 $1
      FileClose $0
    ${EndIf}
  ${EndIf}
  InitPluginsDir
  SetOutPath "$PLUGINSDIR" ; relative names below, so that no letter in the user's name can get in the way
  ${If} $1 != "${ELECTRON}"
    again:
    INetC::get /CAPTION "${NAME}" /BANNER "$(GETTING)" "https://github.com/electron/electron/releases/download/v${ELECTRON}/electron-v${ELECTRON}-win32-x64.zip" "$PLUGINSDIR\electron.zip" /END
    Pop $0
    ${If} $0 == "OK"
      ${DisableX64FSRedirection}
      nsExec::Exec '"$SYSDIR\cmd.exe" /c certutil -hashfile electron.zip SHA256 | findstr /i ${SHA256}'
      Pop $0
      ${EnableX64FSRedirection}
    ${EndIf}
    ${If} $0 != "0"
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(NOTGOT)$\n($0)" /SD IDCANCEL IDRETRY again
      SetErrorLevel 1
      Quit
    ${EndIf}
    CreateDirectory "$PLUGINSDIR\app"
    ${DisableX64FSRedirection}
    nsExec::Exec '"$SYSDIR\tar.exe" -xf electron.zip -C app'
    Pop $0
    ${EnableX64FSRedirection}
    ${If} $0 != "0"
    ${OrIfNot} ${FileExists} "$PLUGINSDIR\app\electron.exe"
      !insertmacro FAIL "unpack $0"
    ${EndIf}
    Rename "$PLUGINSDIR\app\electron.exe" "$PLUGINSDIR\app\${EXE}"
    Delete "$PLUGINSDIR\app\resources\default_app.asar"
  ${EndIf}

  !insertmacro STOP_APP
  ${If} $1 != "${ELECTRON}"
    ${If} ${FileExists} "$INSTDIR\${EXE}"
      RMDir /r "$INSTDIR"
    ${EndIf}
    CreateDirectory "$INSTDIR"
    CopyFiles /SILENT "$PLUGINSDIR\app\*.*" "$INSTDIR"
  ${EndIf}
  ClearErrors
  SetOutPath "$INSTDIR"
  File icon.ico
  File "/oname=resources\app.asar" "${ASAR}"
  ${If} ${Errors}
  ${OrIfNot} ${FileExists} "$INSTDIR\${EXE}"
    !insertmacro FAIL "copy"
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\icon.ico"
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${REMOVE}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${REMOVE}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${REMOVE}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${REMOVE}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${REMOVE}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegStr HKCU "${REMOVE}" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "${REMOVE}" "NoModify" 1
  WriteRegDWORD HKCU "${REMOVE}" "NoRepair" 1
SectionEnd

Function .onInstSuccess
  ${IfNot} ${Silent}
    Exec '"$INSTDIR\${EXE}"'
  ${EndIf}
FunctionEnd

; Rooms, sessions and logins in %LOCALAPPDATA%\choro-relay are kept.
Section Uninstall
  SetOutPath "$TEMP"
  !insertmacro STOP_APP
  ${If} ${FileExists} "$INSTDIR\${EXE}"
    RMDir /r "$INSTDIR"
  ${EndIf}
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  DeleteRegKey HKCU "${REMOVE}"
  DeleteRegValue HKCU "${RUN}\Run" "${ID}"
  DeleteRegValue HKCU "${RUN}\Explorer\StartupApproved\Run" "${ID}"
SectionEnd
