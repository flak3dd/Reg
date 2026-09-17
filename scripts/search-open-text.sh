#!/usr/bin/env bash
# =============================================================================
# search-open-text.sh — Search across all open text files visible on screen.
# Usage:
#   ./search-open-text.sh                # Opens a native Mac prompt dialog
#   ./search-open-text.sh "search_term"  # Searches directly for search_term
# =============================================================================

QUERY="${1:-}"

osascript <<EOF
set inputQuery to "$QUERY"

-- Prompt user for search term if not passed via command line
if inputQuery is "" then
  tell application "System Events"
    activate
    set dialogResult to display dialog "Search across all open text files:" default answer "" with title "Global Text Search" buttons {"Cancel", "Search"} default button "Search"
    set inputQuery to text returned of dialogResult
  end tell
end if

if inputQuery is "" then return "Cancelled"

set matchCount to 0
set matchingDocs to {}
set resultSummary to ""

tell application "TextEdit"
  activate
  set docList to every document
  if (count of docList) is 0 then
    display alert "No open text files found in TextEdit."
    return
  end if

  repeat with doc in docList
    set docName to name of doc
    set docContent to text of doc
    
    -- Check case-insensitive match
    considering case
      ignoring case
        if docContent contains inputQuery then
          set matchCount to matchCount + 1
          copy docName to end of matchingDocs
          
          -- Find matching lines
          set docLines to paragraphs of docContent
          set lineNum to 1
          set foundInDoc to 0
          repeat with aLine in docLines
            if aLine contains inputQuery then
              set foundInDoc to foundInDoc + 1
              if foundInDoc <= 3 then -- Limit snippets per doc
                set snippet to aLine
                if length of snippet > 80 then
                  set snippet to (text 1 thru 80 of snippet) & "..."
                end if
                set resultSummary to resultSummary & "📄 " & docName & " [L" & (lineNum as string) & "]: " & snippet & return
              end if
            end if
            set lineNum to lineNum + 1
          end repeat
          if foundInDoc > 3 then
            set resultSummary to resultSummary & "   (... and " & ((foundInDoc - 3) as string) & " more matches in " & docName & ")" & return
          end if
        end if
      end ignoring
    end considering
  end repeat

  -- Highlight the first matching window and trigger Find in it
  if (count of matchingDocs) > 0 then
    set firstDoc to item 1 of matchingDocs
    set index of window firstDoc to 1
    
    -- Set the system find pasteboard so Cmd+G / Cmd+F already has the query
    set the clipboard to inputQuery
  end if
end tell

-- Display summary results
if matchCount is 0 then
  tell application "System Events"
    display alert "No matches found" message "The term \"" & inputQuery & "\" was not found in any open text window."
  end tell
else
  tell application "System Events"
    display dialog "Found matches in " & (matchCount as string) & " file(s):" & return & return & resultSummary with title "Search Results (" & (matchCount as string) & " files matched)" buttons {"OK"} default button "OK"
  end tell
end if
EOF
