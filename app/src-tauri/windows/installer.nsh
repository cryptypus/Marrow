; Adds Marrow to the right-click menu of File Explorer. Tauri includes this file in its installer.
;
; The options page saves the choice in "ExplorerMenu". Quiet updates honor that choice.
;
; Windows 11 shows them under "Show more options", because its short menu only takes apps from a
; signed package.

!define EXPLORER_CLASSES "Software\Classes"

Var ExplorerMenuBox
Var ExplorerMenuState
Var ExplorerMenuChoice

; `\.` keeps a drive such as `C:\` from swallowing the closing quote.
!macro EXPLORER_ENTRY WHERE LABEL ARGUMENT
  WriteRegStr SHCTX "${EXPLORER_CLASSES}\${WHERE}\shell\${PRODUCTNAME}" "" "${LABEL}"
  WriteRegStr SHCTX "${EXPLORER_CLASSES}\${WHERE}\shell\${PRODUCTNAME}" "Icon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${EXPLORER_CLASSES}\${WHERE}\shell\${PRODUCTNAME}\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"${ARGUMENT}$\""
!macroend

!macro EXPLORER_MENU_ADD
  !insertmacro EXPLORER_ENTRY "*" "Open with ${PRODUCTNAME}" "%1"
  !insertmacro EXPLORER_ENTRY "Directory" "Open in ${PRODUCTNAME}" "%V\."
  !insertmacro EXPLORER_ENTRY "Directory\Background" "Open in ${PRODUCTNAME}" "%V\."
  !insertmacro EXPLORER_ENTRY "Drive" "Open in ${PRODUCTNAME}" "%V\."
!macroend

!macro EXPLORER_MENU_REMOVE
  DeleteRegKey SHCTX "${EXPLORER_CLASSES}\*\shell\${PRODUCTNAME}"
  DeleteRegKey SHCTX "${EXPLORER_CLASSES}\Directory\shell\${PRODUCTNAME}"
  DeleteRegKey SHCTX "${EXPLORER_CLASSES}\Directory\Background\shell\${PRODUCTNAME}"
  DeleteRegKey SHCTX "${EXPLORER_CLASSES}\Drive\shell\${PRODUCTNAME}"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $ExplorerMenuChoice != ""
    WriteRegStr SHCTX "${MANUPRODUCTKEY}" "ExplorerMenu" "$ExplorerMenuChoice"
  ${EndIf}
  ReadRegStr $ExplorerMenuState SHCTX "${MANUPRODUCTKEY}" "ExplorerMenu"
  ${If} $ExplorerMenuState != "0"
    !insertmacro EXPLORER_MENU_ADD
  ${Else}
    ReadRegStr $ExplorerMenuState SHCTX "${EXPLORER_CLASSES}\*\shell\${PRODUCTNAME}\command" ""
    ${If} $ExplorerMenuState == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      !insertmacro EXPLORER_MENU_REMOVE
    ${EndIf}
  ${EndIf}
!macroend

!macro MARROW_SETUP_OPTIONS
  Page custom ShowMarrowOptions SaveMarrowOptions

  Function ShowMarrowOptions
    Call SkipIfPassive
    !insertmacro MUI_HEADER_TEXT "File Explorer integration" "Open a file or folder in ${PRODUCTNAME} from its context menu."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}

    ${NSD_CreateCheckbox} 0u 8u 100% 14u "Add ${PRODUCTNAME} to File Explorer's right-click menu"
    Pop $ExplorerMenuBox
    ${If} $ExplorerMenuChoice == ""
      ReadRegStr $ExplorerMenuChoice SHCTX "${MANUPRODUCTKEY}" "ExplorerMenu"
    ${EndIf}
    ${If} $ExplorerMenuChoice != "0"
      ${NSD_Check} $ExplorerMenuBox
    ${EndIf}
    ${NSD_CreateLabel} 12u 30u 90% 30u "On Windows 11, these commands appear under Show more options."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function SaveMarrowOptions
    ${NSD_GetState} $ExplorerMenuBox $ExplorerMenuChoice
  FunctionEnd
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; An update puts them back itself. Another copy of Marrow keeps its own.
  ReadRegStr $ExplorerMenuState SHCTX "${EXPLORER_CLASSES}\*\shell\${PRODUCTNAME}\command" ""
  ${If} $UpdateMode <> 1
  ${AndIf} $ExplorerMenuState == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
    !insertmacro EXPLORER_MENU_REMOVE
  ${EndIf}
!macroend
