Unicode true
RequestExecutionLevel user
ManifestDPIAware true
ManifestDPIAwareness PerMonitorV2
Name "Chert"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Chert"
SetCompressor /SOLID lzma
SetCompressorDictSize 32
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Chert"
VIAddVersionKey "FileDescription" "Chert 安装程序"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "${AUTHOR}"
VIAddVersionKey "LegalCopyright" "© ${AUTHOR} and Chert contributors"
Icon "${ICON}"
UninstallIcon "${ICON}"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "${SETUP}\associations.nsh"
!addplugindir /x86-unicode "${SETUP}"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Chert"
!define CAP "Software\Chert\Capabilities"
!define CLASSES "Software\Classes"
!define APPS "Software\RegisteredApplications"
!define OPEN '"$INSTDIR\${MAIN_EXE}" -- "%1"'
Page instfiles
UninstPage instfiles
AutoCloseWindow true
Var Flags
Var Interactive
Var Failure
Var DeleteProfile

!macro Wizard Operation
  StrCpy $Interactive 0
  ${IfNot} ${Silent}
    SetSilent silent
    InitPluginsDir
    File "/oname=$PLUGINSDIR\day.png" "${SETUP}\day.png"
    File "/oname=$PLUGINSDIR\night.png" "${SETUP}\night.png"
    ChertSetup::Begin /NOUNLOAD "$PLUGINSDIR" "$INSTDIR" "${VERSION}   ·   Windows x64   ·   ${SIZE_MIB} MiB" "${SIZE_BYTES}" "${Operation}"
    Pop $Flags
    Pop $INSTDIR
    ${If} $Flags == "cancel"
      SetErrorLevel 1
      Quit
    ${ElseIf} $Flags == "error"
      MessageBox MB_OK|MB_ICONSTOP "无法初始化 Chert 安装界面。"
      SetErrorLevel 2
      Quit
    ${EndIf}
    StrCpy $Interactive 1
  ${EndIf}
!macroend

!macro Progress Value
  ${If} $Interactive == 1
    ChertSetup::Progress /NOUNLOAD "${Value}"
  ${EndIf}
!macroend

!macro Writing File Offset
  ${If} $Interactive == 1
    ChertSetup::Writing /NOUNLOAD "${File}" "${Offset}"
  ${EndIf}
!macroend

!macro Complete
  ${If} $Interactive == 1
    ChertSetup::End "$Failure"
    Pop $0
    ${If} $0 == 1
      SetOutPath "$INSTDIR"
      Exec '"$INSTDIR\${MAIN_EXE}"'
    ${EndIf}
  ${EndIf}
  ${If} $Failure != ""
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

!macro RegisterType Extension Kind Label
  WriteRegStr HKCU "${CLASSES}\Chert.${Extension}" "" "Chert ${Label} 文件"
  WriteRegStr HKCU "${CLASSES}\Chert.${Extension}\DefaultIcon" "" '"$INSTDIR\resources\file-icons\${Kind}.ico",0'
  WriteRegStr HKCU "${CLASSES}\Chert.${Extension}\shell\open\command" "" '${OPEN}'
  WriteRegStr HKCU "${CLASSES}\.${Extension}\OpenWithProgids" "Chert.${Extension}" ""
  WriteRegStr HKCU "${CAP}\FileAssociations" ".${Extension}" "Chert.${Extension}"
!macroend

!macro UnregisterType Extension Kind Label
  ReadRegStr $2 HKCU "${CLASSES}\Chert.${Extension}\shell\open\command" ""
  ${If} $2 == '${OPEN}'
    DeleteRegValue HKCU "${CLASSES}\.${Extension}\OpenWithProgids" "Chert.${Extension}"
    DeleteRegKey /ifempty HKCU "${CLASSES}\.${Extension}\OpenWithProgids"
    DeleteRegKey /ifempty HKCU "${CLASSES}\.${Extension}"
    DeleteRegKey HKCU "${CLASSES}\Chert.${Extension}"
  ${EndIf}
!macroend

!macro ContextMenu Class
  WriteRegStr HKCU "${CLASSES}\${Class}\shell\Chert" "" "用 Chert 打开"
  WriteRegStr HKCU "${CLASSES}\${Class}\shell\Chert" "Icon" '"$INSTDIR\${MAIN_EXE}",0'
  WriteRegStr HKCU "${CLASSES}\${Class}\shell\Chert\command" "" '${OPEN}'
!macroend

!macro RemoveMenu Class
  ReadRegStr $2 HKCU "${CLASSES}\${Class}\shell\Chert\command" ""
  ${If} $2 == '${OPEN}'
    DeleteRegKey HKCU "${CLASSES}\${Class}\shell\Chert"
    DeleteRegKey /ifempty HKCU "${CLASSES}\${Class}\shell"
    DeleteRegKey /ifempty HKCU "${CLASSES}\${Class}"
  ${EndIf}
!macroend

!macro RemoveIntegration
  ${If} $Flags & 248
    !insertmacro FileTypes UnregisterType
    ReadRegStr $2 HKCU "${CAP}" "ApplicationIcon"
    ${If} $2 == '"$INSTDIR\${MAIN_EXE}",0'
      DeleteRegKey HKCU "${CAP}"
      DeleteRegKey /ifempty HKCU "Software\Chert"
      ReadRegStr $2 HKCU "${APPS}" "Chert"
      ${If} $2 == "${CAP}"
        DeleteRegValue HKCU "${APPS}" "Chert"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $Flags & 2
    !insertmacro RemoveMenu "*"
    !insertmacro RemoveMenu "Directory"
  ${EndIf}
  System::Call 'shell32::SHChangeNotify(i 0x8000000, i 0, p 0, p 0)'
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "需要 64 位 Windows。" /SD IDOK
    Abort
  ${EndIf}
  SetShellVarContext current
  SetRegView 64
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $0 != ""
    MessageBox MB_OK|MB_ICONSTOP "请先卸载当前版本。个人设置与工程文件会保留。" /SD IDOK
    Abort
  ${EndIf}
  StrCpy $Flags 0
  !insertmacro Wizard "install"
FunctionEnd

Function un.onInit
  SetShellVarContext current
  SetRegView 64
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  StrCmp $0 "$INSTDIR" +2
    Abort
  StrCpy $Flags 0
  !insertmacro Wizard "remove"
  IntOp $DeleteProfile $Flags & 256
  ClearErrors
  ReadRegDWORD $Flags HKCU "${KEY}" "Options"
  IfErrors 0 +2
    Abort
FunctionEnd

Section
  IfFileExists "$SMPROGRAMS\Chert.lnk" conflict
  ${If} $Flags & 1
    IfFileExists "$DESKTOP\Chert.lnk" conflict
  ${EndIf}
  FindFirst $0 $1 "$INSTDIR\*"
  loop:
    StrCmp $1 "" ready
    StrCmp $1 "." next
    StrCmp $1 ".." next
    FindClose $0
  conflict:
    StrCpy $Failure "请使用空目录，并检查是否有同名快捷方式。"
    Goto done
  next:
    FindNext $0 $1
    Goto loop
  ready:
    FindClose $0
    ClearErrors
    SetOverwrite off
    !include "${SETUP}\payload.nsh"
    IfErrors filesFailed
    SetOutPath "$INSTDIR"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    IfErrors filesFailed
    CreateShortcut "$SMPROGRAMS\Chert.lnk" "$INSTDIR\${MAIN_EXE}"
    ${If} $Flags & 1
      CreateShortcut "$DESKTOP\Chert.lnk" "$INSTDIR\${MAIN_EXE}"
    ${EndIf}
    ${If} $Flags & 2
      !insertmacro ContextMenu "*"
      !insertmacro ContextMenu "Directory"
    ${EndIf}
    ${If} $Flags & 248
      WriteRegStr HKCU "${CAP}" "ApplicationIcon" '"$INSTDIR\${MAIN_EXE}",0'
      WriteRegStr HKCU "${CAP}" "ApplicationName" "Chert"
      WriteRegStr HKCU "${CAP}" "ApplicationDescription" "代码编辑器与工程文件预览"
      !insertmacro FileTypes RegisterType
      WriteRegStr HKCU "${APPS}" "Chert" "${CAP}"
    ${EndIf}
    WriteRegStr HKCU "${KEY}" "DisplayName" "Chert"
    WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${KEY}" "Publisher" "${AUTHOR}"
    WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\${MAIN_EXE}"
    WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
    WriteRegDWORD HKCU "${KEY}" "EstimatedSize" ${SIZE_KIB}
    WriteRegDWORD HKCU "${KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
    WriteRegDWORD HKCU "${KEY}" "Options" $Flags
    IfErrors integrationFailed
    ${If} $Flags & 4
      ChertSetup::UserPath /NOUNLOAD "add" "$INSTDIR"
      Pop $0
      ${If} $0 == 0
        Goto integrationFailed
      ${ElseIf} $0 == 2
        IntOp $Flags $Flags & 251
        WriteRegDWORD HKCU "${KEY}" "Options" $Flags
      ${EndIf}
    ${EndIf}
    System::Call 'shell32::SHChangeNotify(i 0x8000000, i 0, p 0, p 0)'
    Goto done
  integrationFailed:
    !insertmacro RemoveIntegration
    DeleteRegKey HKCU "${KEY}"
    Delete "$SMPROGRAMS\Chert.lnk"
    ${If} $Flags & 1
      Delete "$DESKTOP\Chert.lnk"
    ${EndIf}
  filesFailed:
    SetOutPath "$TEMP"
    Delete "$INSTDIR\${MAIN_EXE}"
    Delete "$INSTDIR\Uninstall.exe"
    !include "${REMOVE_FILES}"
    !include "${SETUP}\folders.nsh"
    StrCpy $Failure "请检查安装位置、剩余空间和写入权限。"
  done:
    !insertmacro Complete
SectionEnd

Section "Uninstall"
  !insertmacro Progress 5
  ClearErrors
  Delete "$INSTDIR\${MAIN_EXE}"
  ${If} ${Errors}
    StrCpy $Failure "请关闭 Chert 后重试。"
    Goto done
  ${EndIf}
  !insertmacro Progress 32
  ${If} $DeleteProfile != 0
    ChertSetup::DeleteUserData /NOUNLOAD
    Pop $0
    ${If} $0 != 1
      StrCpy $Failure "个人数据未清理完，请检查文件占用和目录权限后重试。"
      Goto done
    ${EndIf}
  ${EndIf}
  ${If} $Flags & 4
    ChertSetup::UserPath /NOUNLOAD "remove" "$INSTDIR"
    Pop $0
    ${If} $0 == 0
      StrCpy $Failure "无法更新用户 PATH，请检查权限后重试。"
      Goto done
    ${EndIf}
  ${EndIf}
  !insertmacro RemoveIntegration
  !insertmacro Progress 55
  ClearErrors
  !include "${REMOVE_FILES}"
  ${If} ${Errors}
    StrCpy $Failure "仍有程序文件被占用，请关闭相关进程后重试。"
    Goto done
  ${EndIf}
  !include "${SETUP}\folders.nsh"
  Delete "$SMPROGRAMS\Chert.lnk"
  ${If} $Flags & 1
    Delete "$DESKTOP\Chert.lnk"
  ${EndIf}
  DeleteRegKey HKCU "${KEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  done:
    !insertmacro Complete
SectionEnd
