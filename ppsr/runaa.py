import re

pattern = re.compile(r"^(5[1-5]|2[2-7])")

with open("wa_progress.txt", "r", encoding="utf-8") as infile, open("output.txt", "w", encoding="utf-8") as outfile:
    for line in infile:
        if pattern.match(line.strip()):
            outfile.write(line)
