; One file type the app registered with Windows (src/main/winAssoc.ts).
!macro removeFileType EXT
  DeleteRegKey HKCU "Software\Classes\gauzzaDocs.${EXT}"
  DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgids" "gauzzaDocs.${EXT}"
  DeleteRegKey HKCU "Software\Classes\SystemFileAssociations\.${EXT}\shell\gauzzaDocs"
!macroend

; Take away what the app set up on first start: its command-line launchers and file types. An update runs the old
; version's uninstaller too, and must leave them alone.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    Delete "$LOCALAPPDATA\Microsoft\WindowsApps\gdocs.cmd"
    Delete "$LOCALAPPDATA\Microsoft\WindowsApps\gauzzadocs.cmd"
    !insertmacro removeFileType "docx"
    !insertmacro removeFileType "md"
    !insertmacro removeFileType "markdown"
    !insertmacro removeFileType "xlsx"
    !insertmacro removeFileType "pptx"
    !insertmacro removeFileType "gdesign"
    !insertmacro removeFileType "csv"
    !insertmacro removeFileType "tsv"
    !insertmacro removeFileType "pdf"
    !insertmacro removeFileType "txt"
    !insertmacro removeFileType "log"
    !insertmacro removeFileType "json"
    !insertmacro removeFileType "jsonc"
    !insertmacro removeFileType "yaml"
    !insertmacro removeFileType "yml"
    !insertmacro removeFileType "toml"
    !insertmacro removeFileType "env"
    !insertmacro removeFileType "ini"
    !insertmacro removeFileType "cfg"
    !insertmacro removeFileType "conf"
    DeleteRegKey HKCU "Software\gauzzaDocs"
    DeleteRegValue HKCU "Software\RegisteredApplications" "gauzzaDocs"
  ${endIf}
!macroend
