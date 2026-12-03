#!/usr/bin/env bash
# ==============================================================================
#  FEATHERLESS VIOLET / CYAN MATRIX LOGO
#  Perfected Geometry Mask & Double-Density Rain
# ==============================================================================

cleanup() {
  printf "\033[?25h\033[0m\033[?1049l"
  stty echo icanon 2>/dev/null || true
  exit 0
}
trap cleanup EXIT INT TERM

# Enter alternate screen buffer & hide cursor
printf "\033[?1049h\033[?25l\033[2J"
stty -echo -icanon min 0 time 0 2>/dev/null || true

# Hardcoded Featherless Violet/Cyan Palette
C_LEAD="\033[38;2;255;255;255;1m"
C_SPARK="\033[38;2;0;242;254;1m"
C_T1="\033[38;2;6;182;212m"
C_T2="\033[38;2;168;85;247m"
C_FAINT="\033[38;2;88;28;135m"
C_OFF="\033[0m"

GLYPHS=("ア" "イ" "ウ" "エ" "オ" "カ" "キ" "ク" "ケ" "コ" "0" "1" "λ" "⚡" "∆" "∇")
NUM_GLYPHS=${#GLYPHS[@]}

COLS=$(tput cols 2>/dev/null || echo 80)
LINES=$(tput lines 2>/dev/null || echo 24)

# Initialize double-density rain arrays (2 drops per column)
for ((c=1; c<=COLS; c++)); do
  Y1[$c]=$((RANDOM % LINES - LINES))
  LEN1[$c]=$((RANDOM % 15 + 10))
  Y2[$c]=$((RANDOM % LINES - LINES*2)) # Staggered second drop
  LEN2[$c]=$((RANDOM % 15 + 10))
done

# Mathematical mask for the precise 'F' emblem shape
is_inside() {
  local cx=$(($1 - COLS/2))
  local cy=$(($2 - LINES/2))
  
  # Slant factor (2 columns left for every 1 row down matches terminal aspect ratio)
  local S=$((cx + 2 * cy)) 

  # Top Bar (Long Parallelogram)
  if (( cy >= -12 && cy <= -7 && S >= -33 && S <= 12 )); then return 0; fi
  
  # Middle Bar (Short Parallelogram)
  if (( cy >= -4 && cy <= 1 && S >= -33 && S <= -8 )); then return 0; fi
  
  # Bottom Stem (Straight left edge aligned with mid-bar, slanted right edge tapering to point)
  if (( cy >= 4 && cy <= 14 && cx >= -35 && S <= -8 )); then return 0; fi

  return 1
}

# Function to draw a single drop
draw_drop() {
  local c=$1
  local hy=$2
  local dlen=$3

  # White-Hot Lead
  if is_inside "$c" "$hy"; then
    printf "\033[%d;%dH%b%s%b" "$hy" "$c" "$C_LEAD" "${GLYPHS[RANDOM % NUM_GLYPHS]}" "$C_OFF"
  fi

  # Cyan Spark
  local t1=$((hy - 1))
  if is_inside "$c" "$t1"; then
    printf "\033[%d;%dH%b%s%b" "$t1" "$c" "$C_SPARK" "${GLYPHS[RANDOM % NUM_GLYPHS]}" "$C_OFF"
  fi

  # Ultraviolet Mid-Trail
  local t2=$((hy - 3))
  if is_inside "$c" "$t2"; then
    printf "\033[%d;%dH%b%s%b" "$t2" "$c" "$C_T2" "${GLYPHS[RANDOM % NUM_GLYPHS]}" "$C_OFF"
  fi

  # Abyssal Purple Faint Tail
  local t3=$((hy - 6))
  if is_inside "$c" "$t3"; then
    printf "\033[%d;%dH%b%s%b" "$t3" "$c" "$C_FAINT" "${GLYPHS[RANDOM % NUM_GLYPHS]}" "$C_OFF"
  fi

  # Erase Tail outside the visible bounds
  local ty=$((hy - dlen))
  if (( ty > 0 && ty <= LINES )); then
    printf "\033[%d;%dH " "$ty" "$c"
  fi
}

# Main Render Loop
while true; do
  for ((c=1; c<=COLS; c++)); do
    
    # Process Drop 1
    draw_drop "$c" "${Y1[$c]}" "${LEN1[$c]}"
    ((Y1[$c]++))
    if (( Y1[$c] - LEN1[$c] > LINES )); then
      Y1[$c]=$((RANDOM % 5 - 5))
      LEN1[$c]=$((RANDOM % 15 + 10))
    fi

    # Process Drop 2
    draw_drop "$c" "${Y2[$c]}" "${LEN2[$c]}"
    ((Y2[$c]++))
    if (( Y2[$c] - LEN2[$c] > LINES )); then
      Y2[$c]=$((RANDOM % 5 - 5))
      LEN2[$c]=$((RANDOM % 15 + 10))
    fi

  done

  # Regulate frame rate
  sleep 0.03
done
