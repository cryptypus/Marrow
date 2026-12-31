; Adds Marrow to the right-click menu of File Explorer. Tauri includes this file in its installer.
;
; The last page asks, next to the desktop shortcut. The answer is kept in "ExplorerMenu", so that
; an update does not bring back what the user turned off. A silent installation adds the entries.
;
; Windows 11 shows them under "Show more options", because its short menu only takes apps from a
; signed package.

!define EXPLORER_CLASSES "Software\Classes"

Var ExplorerMenuBox
Var ExplorerMenuState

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
  ReadRegStr $ExplorerMenuState SHCTX "${MANUPRODUCTKEY}" "ExplorerMenu"
  ${If} $ExplorerMenuState != "0"
    !insertmacro EXPLORER_MENU_ADD
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowExplorerMenuBox
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE LeaveExplorerMenuBox

  Function ShowExplorerMenuBox
    ; 20 below the box for the desktop shortcut, as that one is below the first.
    ${NSD_CreateCheckbox} 120u 130u 195u 10u "Add ${PRODUCTNAME} to File Explorer's right-click menu"
    Pop $ExplorerMenuBox
    SetCtlColors $ExplorerMenuBox "${MUI_TEXTCOLOR}" "${MUI_BGCOLOR}"
    ReadRegStr $ExplorerMenuState SHCTX "${MANUPRODUCTKEY}" "ExplorerMenu"
    ${If} $ExplorerMenuState != "0"
      ${NSD_Check} $ExplorerMenuBox
    ${EndIf}
  FunctionEnd

  Function LeaveExplorerMenuBox
    ${NSD_GetState} $ExplorerMenuBox $ExplorerMenuState
    ${If} $ExplorerMenuState = ${BST_CHECKED}
      WriteRegStr SHCTX "${MANUPRODUCTKEY}" "ExplorerMenu" "1"
      !insertmacro EXPLORER_MENU_ADD
    ${Else}
      WriteRegStr SHCTX "${MANUPRODUCTKEY}" "ExplorerMenu" "0"
      !insertmacro EXPLORER_MENU_REMOVE
    ${EndIf}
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
