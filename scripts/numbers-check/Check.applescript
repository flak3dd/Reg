	-- Numbers "Check" Quick Action
	-- Select contiguous cells (typically pan | expiry | cvv) → right-click → Services → Check
	-- Runs WA checkout (3-month term) via wa_checkout_controller + src/checkout.ts

	on run
		-- ===== CONFIG =====
		-- Prefer scripts/numbers-check, then the compat symlink at repo root
		set toolRoot to "/Users/adminuser/r/scripts/numbers-check"
		try
			do shell script "test -f " & quoted form of (toolRoot & "/check.py")
		on error
			try
				set toolRoot to "/Users/adminuser/r/numbers-check"
				do shell script "test -f " & quoted form of (toolRoot & "/check.py")
			on error
				set toolRoot to (do shell script "echo $HOME") & "/r/scripts/numbers-check"
			end try
		end try
		
		set checkPy to toolRoot & "/check.py"
		-- Walk up until package.json (repo root), whether toolRoot is scripts/… or a symlink
		set projectRoot to do shell script "cd " & quoted form of toolRoot & " && while [ ! -f package.json ] && [ \"$PWD\" != / ]; do cd ..; done; pwd"
		
		-- Resolve python3
		set pyBin to do shell script "command -v python3 || true"
		if pyBin is "" then
			set possible to {"/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"}
			repeat with p in possible
				try
					do shell script "test -x " & quoted form of p
					set pyBin to p
					exit repeat
				end try
			end repeat
		end if
		if pyBin is "" then
			display dialog "python3 not found. Install Python 3 or edit Check.applescript." buttons {"OK"} default button 1 with icon stop
			return
		end if
		
		try
			do shell script "test -f " & quoted form of checkPy
		on error
			display dialog "Cannot find check.py at:" & return & checkPy & return & return & "Install numbers-check under /Users/adminuser/r/scripts/numbers-check" buttons {"OK"} default button 1 with icon stop
			return
		end try
		
		-- ===== EXTRACT SELECTION FROM NUMBERS =====
		set cellValues to {}
		set selectionName to ""
		
		try
			tell application "Numbers"
				if not (exists front document) then error "No Numbers document open."
				
				tell front document
					tell active sheet
						set theTable to first table whose class of selection range is range
						set selRange to selection range of theTable
						set selectionName to name of selRange
						
						set theCells to cells of selRange
						repeat with c in theCells
							set v to value of c
							if v is missing value then
								set end of cellValues to ""
							else
								set end of cellValues to (v as text)
							end if
						end repeat
					end tell
				end tell
			end tell
		on error errMsg
			display dialog "Failed to read Numbers selection:" & return & return & errMsg buttons {"OK"} default button 1 with icon stop
			return
		end try
		
		if (count of cellValues) is 0 then
			display dialog "No cells selected." buttons {"OK"} default button 1 with icon caution
			return
		end if
		
		-- ===== BUILD COMMAND =====
		set argList to ""
		repeat with v in cellValues
			set argList to argList & " " & quoted form of v
		end repeat
		
		-- PATH for node/npx used by checkout spawn
		set envPrefix to "export PATH=\"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH\"; "
		set envPrefix to envPrefix & "export CHECK_TERM=3 CHECK_HEADLESS=1 CHECK_MAX_PLATES=1 CHECK_NOTIFY=1; "
		set cmd to envPrefix & "cd " & quoted form of projectRoot & " && " & quoted form of pyBin & " " & quoted form of checkPy & argList
		
		set shellResult to ""
		try
			-- long timeout: checkout can take several minutes
			set shellResult to do shell script cmd
		on error errMsg number errNum
			-- Still show stderr/stdout mix from do shell script
			set shellResult to errMsg
			set popupBody to shellResult
			if length of popupBody > 1400 then
				set popupBody to text 1 thru 1400 of popupBody & return & return & "… (truncated – full results in the log file)"
			end if
			display dialog "Selection: " & selectionName & return & return & popupBody buttons {"Open Log", "OK"} default button "OK" with title "Check Failed" with icon stop
			if button returned of result is "Open Log" then
				my openLog()
			end if
			return
		end try
		
		-- ===== POPUP =====
		set popupBody to shellResult
		if length of popupBody > 1400 then
			set popupBody to text 1 thru 1400 of popupBody & return & return & "… (truncated – full results in the log file)"
		end if
		
		set dialogResult to display dialog "Selection: " & selectionName & return & return & popupBody buttons {"Open Log", "OK"} default button "OK" with title "Check Results" with icon note
		
		if button returned of dialogResult is "Open Log" then
			my openLog()
		end if
	end run

	on openLog()
		set resultsFile to (path to home folder as text) & "Documents:Numbers_WA_Check_Results.txt"
		try
			tell application "TextEdit"
				activate
				open resultsFile
			end tell
		on error
			do shell script "open -a TextEdit " & quoted form of ((do shell script "echo $HOME") & "/Documents/Numbers_WA_Check_Results.txt")
		end try
	end openLog
