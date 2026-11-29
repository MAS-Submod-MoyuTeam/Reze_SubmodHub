// Package textdiff turns two text files into the line diff the review page
// shows.
//
// A reviewer deciding on a build needs to read what a script now says, not only
// that its hash moved: "main.rpy grew by 2 KB" cannot tell a fixed typo from an
// added credential read. The package stays independent of HTTP and ZIP —
// httpapi reads the two archive entries and hands the bytes here.
package textdiff

import (
	"fmt"
	"strings"
)

// Row is one rendered line of a unified diff. Only the gutters that apply are
// set, so the page can leave the other one empty exactly like git does.
type Row struct {
	Kind    string `json:"kind"` // context | added | removed
	OldLine int    `json:"old_line,omitempty"`
	NewLine int    `json:"new_line,omitempty"`
	Text    string `json:"text"`
}

// Hunk is a contiguous region of change together with its surrounding context.
// Header repeats the numbers in the `@@ -a,b +c,d @@` spelling reviewers know
// from git, so the page never has to reconstruct it.
type Hunk struct {
	Header   string `json:"header"`
	OldStart int    `json:"old_start"`
	OldLines int    `json:"old_lines"`
	NewStart int    `json:"new_start"`
	NewLines int    `json:"new_lines"`
	Rows     []Row  `json:"rows"`
}

const (
	// MaxLines bounds one side of a comparison. Past it the diff would cost more
	// than the reviewer gets out of it, and httpapi reports the file as too large
	// to compare inline instead.
	MaxLines = 12000
	// maxEditDistance bounds the Myers search. Two files that differ in more
	// lines than this are shown as a whole-file replacement: a bounded answer
	// beats an unbounded search on a request thread.
	maxEditDistance = 800
)

// SplitLines splits file content into lines the way a reviewer counts them:
// one entry per line, no trailing empty element for a final newline, and CRLF
// treated as plain LF so a Windows-built release does not read as "every line
// changed".
func SplitLines(data []byte) []string {
	text := string(data)
	if text == "" {
		return nil
	}
	lines := strings.Split(text, "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	for i := range lines {
		lines[i] = strings.TrimSuffix(lines[i], "\r")
	}
	return lines
}

// move is one step of the edit path. before/after name the line consumed on
// that side, or -1 when the step does not consume a line there.
type move struct {
	kind   byte // ' ' equal, '-' removed, '+' added
	before int
	after  int
}

// snapshot is the Myers frontier at the start of one edit-distance step, cut
// down to the diagonal range that step can still reach. Keeping only that range
// makes the trace cost O(d²) instead of O(d·(n+m)).
type snapshot struct {
	base int
	vals []int
}

func (s snapshot) at(k int) int {
	index := k - s.base
	if index < 0 || index >= len(s.vals) {
		return -1
	}
	return s.vals[index]
}

// Unified compares two files and returns the hunks a reviewer reads.
//
// added/removed count the whole comparison, not only the rows that fit under
// maxRows: the numbers in the summary must not shrink just because the body was
// cut. wholeFile reports that the two sides were too different (or too large)
// for a line-by-line path, so the caller can label the result honestly.
func Unified(before, after []string, contextLines, maxRows int) (hunks []Hunk, added, removed int, wholeFile, truncated bool) {
	if contextLines < 0 {
		contextLines = 0
	}
	moves, wholeFile := diffMoves(before, after)
	for _, mv := range moves {
		switch mv.kind {
		case '+':
			added++
		case '-':
			removed++
		}
	}
	if added == 0 && removed == 0 {
		return nil, 0, 0, wholeFile, false
	}

	// oldLine[i] / newLine[i] count the lines consumed before move i, so the
	// line number of a move is that count + 1.
	oldLine := make([]int, len(moves)+1)
	newLine := make([]int, len(moves)+1)
	for i, mv := range moves {
		oldLine[i+1], newLine[i+1] = oldLine[i], newLine[i]
		if mv.kind != '+' {
			oldLine[i+1]++
		}
		if mv.kind != '-' {
			newLine[i+1]++
		}
	}

	var changed []int
	for i, mv := range moves {
		if mv.kind != ' ' {
			changed = append(changed, i)
		}
	}

	total := 0
	for start := 0; start < len(changed); {
		lo, hi := changed[start], changed[start]
		next := start + 1
		for next < len(changed) && changed[next]-hi-1 <= 2*contextLines {
			hi = changed[next]
			next++
		}
		start = next

		from, to := lo-contextLines, hi+1+contextLines
		if from < 0 {
			from = 0
		}
		if to > len(moves) {
			to = len(moves)
		}
		rows := make([]Row, 0, to-from)
		for i := from; i < to; i++ {
			mv := moves[i]
			var row Row
			switch mv.kind {
			case '+':
				row = Row{Kind: "added", NewLine: newLine[i] + 1, Text: after[mv.after]}
			case '-':
				row = Row{Kind: "removed", OldLine: oldLine[i] + 1, Text: before[mv.before]}
			default:
				row = Row{Kind: "context", OldLine: oldLine[i] + 1, NewLine: newLine[i] + 1, Text: before[mv.before]}
			}
			rows = append(rows, row)
		}
		if maxRows > 0 && total+len(rows) > maxRows {
			truncated = true
			break
		}
		total += len(rows)

		oldStart, newStart := oldLine[from], newLine[from]
		oldCount, newCount := oldLine[to]-oldLine[from], newLine[to]-newLine[from]
		// A unified header names the first line the hunk touches; a hunk that
		// only adds lines touches none on the old side, so it points at the line
		// before it (`-0,0` at the top of the file).
		if oldCount > 0 {
			oldStart++
		}
		if newCount > 0 {
			newStart++
		}
		hunks = append(hunks, Hunk{
			Header:   fmt.Sprintf("@@ -%d,%d +%d,%d @@", oldStart, oldCount, newStart, newCount),
			OldStart: oldStart,
			OldLines: oldCount,
			NewStart: newStart,
			NewLines: newCount,
			Rows:     rows,
		})
	}
	return hunks, added, removed, wholeFile, truncated
}

// diffMoves runs Myers' algorithm over the two line lists. When the files are
// too large to compare or differ past the edit-distance budget, it falls back to
// "the whole file was replaced", which is still a truthful rendering.
func diffMoves(before, after []string) ([]move, bool) {
	n, m := len(before), len(after)
	if n+m > MaxLines {
		return replaceAll(n, m), true
	}
	if n == 0 && m == 0 {
		return nil, false
	}

	max := n + m
	offset := max + 1
	frontier := make([]int, 2*max+3)
	for i := range frontier {
		frontier[i] = -1
	}
	frontier[offset+1] = 0

	trace := make([]snapshot, 0, 32)
	distance := -1
	for d := 0; d <= max; d++ {
		if d > maxEditDistance {
			break
		}
		trace = append(trace, snapshot{
			base: -d - 1,
			vals: append([]int(nil), frontier[offset-d-1:offset+d+2]...),
		})
		for k := -d; k <= d; k += 2 {
			var x int
			if k == -d || (k != d && frontier[offset+k-1] < frontier[offset+k+1]) {
				x = frontier[offset+k+1]
			} else {
				x = frontier[offset+k-1] + 1
			}
			y := x - k
			for x < n && y < m && before[x] == after[y] {
				x++
				y++
			}
			frontier[offset+k] = x
			if x >= n && y >= m {
				distance = d
				break
			}
		}
		if distance >= 0 {
			break
		}
	}
	if distance < 0 {
		return replaceAll(n, m), true
	}
	return backtrack(before, after, trace, distance), false
}

// backtrack walks the recorded frontier backwards from the end of both files,
// collecting the steps in reverse.
func backtrack(before, after []string, trace []snapshot, distance int) []move {
	x, y := len(before), len(after)
	reversed := make([]move, 0, len(before)+len(after))
	for d := distance; d > 0; d-- {
		front := trace[d]
		k := x - y
		prevK := k - 1
		if k == -d || (k != d && front.at(k-1) < front.at(k+1)) {
			prevK = k + 1
		}
		prevX := front.at(prevK)
		prevY := prevX - prevK
		for x > prevX && y > prevY {
			reversed = append(reversed, move{' ', x - 1, y - 1})
			x--
			y--
		}
		if x == prevX {
			reversed = append(reversed, move{'+', -1, y - 1})
		} else {
			reversed = append(reversed, move{'-', x - 1, -1})
		}
		x, y = prevX, prevY
	}
	// What is left once no edit is left is the shared prefix.
	for x > 0 && y > 0 {
		reversed = append(reversed, move{' ', x - 1, y - 1})
		x--
		y--
	}
	for i, j := 0, len(reversed)-1; i < j; i, j = i+1, j-1 {
		reversed[i], reversed[j] = reversed[j], reversed[i]
	}
	return reversed
}

// replaceAll reports every old line as removed and every new line as added.
func replaceAll(n, m int) []move {
	moves := make([]move, 0, n+m)
	for i := 0; i < n; i++ {
		moves = append(moves, move{'-', i, -1})
	}
	for i := 0; i < m; i++ {
		moves = append(moves, move{'+', -1, i})
	}
	return moves
}
