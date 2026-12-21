"""Keep the score's notations on the notes an ABC edit leaves unchanged (``apply_abc_edit``).

ABC carries pitches, durations and ties, not the score's slurs, articulations, fermatas, lyrics
or directions. An edited bar is rebuilt from the ABC, so without this step re-applying an
unchanged export would strip them. A new note whose onset, pitch and duration equal an original
note of the same bar is that note: it gets the original's ties, notations and lyrics back, and
the directions (dynamics, hairpins, words, ...) that stood before it are put back before it.

Ties, slurs and hairpins have two ends. An end is kept only when its other end is kept too or
lies outside the edited bars; an end outside the range whose partner was removed is reported on
its own (untouched) bar. What the edit removes is counted per bar and reported by kind.

No MCP imports: plain ElementTree.
"""

from __future__ import annotations

import copy
import re
from dataclasses import dataclass, field
from fractions import Fraction
from xml.etree.ElementTree import Element

from .abc_staff import on_staff

__all__ = ["carry_notations"]

_INTEGER = re.compile(r"[+-]?\d{1,9}")
# Children of <note> that come after <notations> (MusicXML schema order).
_AFTER_NOTATIONS = ("lyric", "play", "listen")
_AFTER_LYRIC = ("play", "listen")
# Children of <note> that come before <tie>.
_BEFORE_TIE = ("grace", "cue", "chord", "pitch", "unpitched", "rest", "duration")
# Containers inside <notations> whose children are merged one by one.
_CONTAINERS = ("articulations", "ornaments", "technical")
# Directions the edited bar's shell keeps already (abc_edit._kept_leading).
_SHELL_KINDS = {"rehearsal", "segno", "coda", "metronome"}

# Kinds counted per bar: (code, what, counter)
_NOTATION_TAGS = (
    "fermata", "arpeggiate", "non-arpeggiate", "glissando", "slide", "wedge", "words", "pedal",
    "octave-shift", "dashes", "bracket",
)


def _count_children(tag: str):
    return lambda m: sum(len(list(found)) for found in m.iter(tag))


def _count(*tags: str):
    return lambda m: sum(1 for tag in tags for _ in m.iter(tag))


_KINDS = (
    ("DYNAMICS_DROPPED", "dynamics", _count("dynamics")),
    ("LYRICS_DROPPED", "lyrics", _count("lyric")),
    ("ARTICULATION_DROPPED", "articulations", _count_children("articulations")),
    ("TIES_DROPPED", "ties", _count("tie")),
    ("SLURS_DROPPED", "slurs", _count("slur")),
    (
        "NOTATION_DROPPED",
        "fermatas, ornaments, hairpins or text directions",
        lambda m: _count(*_NOTATION_TAGS)(m) + _count_children("ornaments")(m) + _count_children("technical")(m),
    ),
)


@dataclass(eq=False)
class _Item:
    """A note or a direction of the original part, where it stands, and what it is tied to."""

    element: Element
    position: int  # index of its measure in the part
    onset: Fraction
    head: Element | None = None  # notes: the chord's first note; directions: the note they stand before
    after_last: bool = False  # a direction after the bar's last note (anchored to that note's end)
    voice: str = "1"
    duration: Fraction = Fraction(0)
    key: tuple = ()
    partners: dict[str, list["_Item"]] = field(default_factory=dict)  # kind -> other ends


def carry_notations(
    originals: list[Element],
    start_divisions: list[int],
    replacements: dict[int, Element],
    new_divisions: dict[int, int],
    edited: list[int],
    numbers: list,
    staff: str | None = None,
) -> list[tuple[str, str, int]]:
    """Put the notations of unchanged notes back into the edited bars (in place).

    ``originals`` are the part's measures, ``start_divisions`` the divisions in force at the
    start of each; ``replacements`` maps the edited positions (and possibly a bar after them that
    only restores divisions) to their new measures, ``new_divisions`` the divisions at the start
    of each edited bar. Returns ``(code, message, measure number)`` for every kind of marking a bar
    lost and for every tie or slur end outside the range that lost its partner. With a ``staff``,
    only that staff was edited: the other staves' notes and directions are left as they are.
    """
    in_range = set(edited)
    notes, directions = [], []
    for position, measure in enumerate(originals):
        found_notes, found_directions = _timeline(measure, position, start_divisions[position])
        notes += [item for item in found_notes if on_staff(item.element, staff)]
        directions += [item for item in found_directions if on_staff(item.element, staff)]
    _pair_ties(notes)
    _pair_numbered(notes, "slur", lambda item: _notations(item.element, "slur"))
    _pair_numbered(directions, "wedge", lambda item: item.element.findall("direction-type/wedge"))

    matches: dict[int, Element] = {}  # id(original note) -> new note
    for position in edited:
        new_notes, _ = _timeline(replacements[position], position, new_divisions[position])
        new_notes = [item for item in new_notes if on_staff(item.element, staff)]
        matches.update(_match([n for n in notes if n.position == position], new_notes))

    def kept(item: _Item, kind: str) -> bool:
        anchor = item.element if item.head is None or item.element.tag == "note" else item.head
        if id(anchor) not in matches:
            return False
        return all(
            other.position not in in_range or id(_anchor(other)) in matches
            for other in item.partners.get(kind, [])
        )

    for item in notes:
        if item.position in in_range and id(item.element) in matches:
            _carry_note(item, matches[id(item.element)], kept)
    for item in directions:
        if item.position in in_range and item.head is not None and kept(item, "wedge"):
            _carry_direction(item, matches[id(item.head)], replacements[item.position],
                             new_divisions[item.position], start_divisions[item.position])

    found = []
    for position in edited:
        found += _losses(originals[position], replacements[position], numbers[position])
    found += _edge_losses(notes, directions, in_range, matches, kept, numbers)
    return list(dict.fromkeys(found))


# --- Reading a measure -------------------------------------------------------------------------


def _timeline(measure: Element, position: int, divisions: int) -> tuple[list[_Item], list[_Item]]:
    """The measure's notes (with onset, duration, pitch, voice) and directions (with the note
    they stand before), in document order."""
    notes: list[_Item] = []
    directions: list[_Item] = []
    pending: list[_Item] = []
    onset = Fraction(0)
    last_onset, last_head = Fraction(0), None
    for child in measure:
        if child.tag == "attributes" and (value := _int(child.findtext("divisions"))):
            divisions = value
        elif child.tag == "note":
            grace = child.find("grace") is not None
            duration = Fraction(0) if grace else Fraction(_int(child.findtext("duration")) or 0, divisions)
            if child.find("chord") is not None and last_head is not None:
                start, head = last_onset, last_head
            else:
                start, head = onset, child
                if not grace:
                    onset += duration
                last_onset, last_head = start, child
            for direction in pending:
                direction.head = head
            pending = []
            notes.append(
                _Item(child, position, start, head, voice=(child.findtext("voice") or "1").strip(),
                      duration=duration, key=(start, duration, _pitch(child), grace))
            )
        elif child.tag in ("backup", "forward"):
            step = Fraction(_int(child.findtext("duration")) or 0, divisions)
            onset += -step if child.tag == "backup" else step
        elif child.tag == "direction" and not _is_shell_direction(child, notes):
            item = _Item(child, position, onset)
            directions.append(item)
            pending.append(item)
    for direction in pending:  # after the last note: anchored to the end of that note
        direction.head = last_head
        direction.after_last = True
    return notes, directions


def _is_shell_direction(direction: Element, notes_so_far: list) -> bool:
    kinds = {found.tag for found in direction.findall("direction-type/*")}
    return not notes_so_far and (bool(kinds & _SHELL_KINDS) or direction.find("sound[@tempo]") is not None)


def _pitch(note: Element) -> tuple:
    if note.find("rest") is not None:
        return ("rest",)
    if note.find("unpitched") is not None:
        return ("unpitched", note.findtext("unpitched/display-step"), note.findtext("unpitched/display-octave"))
    alter = (note.findtext("pitch/alter") or "0").strip()
    try:
        alter = str(Fraction(alter))
    except (ValueError, ZeroDivisionError):
        alter = "0"
    return ((note.findtext("pitch/step") or "").strip(), alter, (note.findtext("pitch/octave") or "").strip())


def _match(originals: list[_Item], new: list[_Item]) -> dict[int, Element]:
    """Each original note to the first unused new note with the same onset, duration and pitch."""
    free: dict[tuple, list[Element]] = {}
    for item in new:
        free.setdefault(item.key, []).append(item.element)
    matches = {}
    for item in originals:
        if candidates := free.get(item.key):
            matches[id(item.element)] = candidates.pop(0)
    return matches


# --- Pairing the ends of ties, slurs and hairpins ----------------------------------------------


def _pair_ties(notes: list[_Item]) -> None:
    open_ties: dict[tuple, _Item] = {}  # (voice, pitch) -> note with an open tie
    for item in notes:
        types = _tie_types(item.element)
        slot = (item.voice, item.key[2])
        if "stop" in types and slot in open_ties:
            _link(open_ties.pop(slot), item, "tie")
        if "start" in types:
            open_ties[slot] = item


def _pair_numbered(items: list[_Item], kind: str, ends) -> None:
    open_ends: dict[str, _Item] = {}
    for item in items:
        for end in ends(item):
            number = end.get("number", "1")
            if end.get("type") in ("start", "crescendo", "diminuendo"):
                open_ends[number] = item
            elif end.get("type") == "stop" and number in open_ends:
                _link(open_ends.pop(number), item, kind)


def _link(first: _Item, second: _Item, kind: str) -> None:
    first.partners.setdefault(kind, []).append(second)
    second.partners.setdefault(kind, []).append(first)


def _anchor(item: _Item) -> Element:
    return item.element if item.element.tag == "note" else item.head


def _tie_types(note: Element) -> set[str]:
    return {tie.get("type") for tie in note.findall("tie")} | {t.get("type") for t in _notations(note, "tied")}


def _notations(note: Element, tag: str) -> list[Element]:
    return [found for notations in note.findall("notations") for found in notations.findall(tag)]


# --- Carrying ----------------------------------------------------------------------------------


def _carry_note(item: _Item, new: Element, kept) -> None:
    original = item.element
    for tie in original.findall("tie"):
        if kept(item, "tie") and new.find(f"tie[@type='{tie.get('type')}']") is None:
            _insert_tie(new, copy.deepcopy(tie))
    for notations in original.findall("notations"):
        for child in notations:
            if child.tag == "tied" and not kept(item, "tie"):
                continue
            if child.tag == "slur" and not kept(item, "slur"):
                continue
            _merge_notation(new, child)
    if new.find("lyric") is None:
        for lyric in original.findall("lyric"):
            _insert_before(new, copy.deepcopy(lyric), _AFTER_LYRIC)


def _merge_notation(new: Element, child: Element) -> None:
    notations = new.find("notations")
    if notations is None:
        notations = Element("notations")
        _insert_before(new, notations, _AFTER_NOTATIONS)
    if child.tag in _CONTAINERS:
        target = notations.find(child.tag)
        if target is None:
            notations.append(copy.deepcopy(child))
            return
        for inner in child:
            if target.find(inner.tag) is None:
                target.append(copy.deepcopy(inner))
        return
    same = [
        found for found in notations.findall(child.tag)
        if found.get("type") == child.get("type") and found.get("number", "1") == child.get("number", "1")
    ]
    if not same:
        notations.append(copy.deepcopy(child))


def _carry_direction(item: _Item, new_note: Element, measure: Element, new_div: int, old_div: int) -> None:
    direction = copy.deepcopy(item.element)
    offset = direction.find("offset")
    if offset is not None and (value := _int(offset.text)) is not None:
        offset.text = str(round(Fraction(value * new_div, old_div)))
    children = list(measure)
    head = _head_of(children, new_note)
    if item.after_last:
        index = _end_of_chord(children, head)
    else:
        index = children.index(head)
    measure.insert(index, direction)


def _head_of(children: list[Element], note: Element) -> Element:
    index = children.index(note)
    while index > 0 and children[index].find("chord") is not None and children[index - 1].tag == "note":
        index -= 1
    return children[index]


def _end_of_chord(children: list[Element], head: Element) -> int:
    index = children.index(head) + 1
    while index < len(children) and children[index].tag == "note" and children[index].find("chord") is not None:
        index += 1
    return index


def _insert_tie(note: Element, tie: Element) -> None:
    children = list(note)
    index = max((i for i, c in enumerate(children) if c.tag in _BEFORE_TIE or c.tag == "tie"), default=-1) + 1
    note.insert(index, tie)


def _insert_before(note: Element, element: Element, following: tuple[str, ...]) -> None:
    index = next((i for i, child in enumerate(note) if child.tag in following), len(note))
    note.insert(index, element)


# --- Reporting ---------------------------------------------------------------------------------


def _losses(original: Element, new: Element, number) -> list[tuple[str, str, int]]:
    found = []
    for code, what, counter in _KINDS:
        before, after = counter(original), counter(new)
        if after < before:
            kept_text = "none" if after == 0 else f"{after} of them"
            found.append((code, f"Measure {number} had {what} in the score; the edit keeps {kept_text}.", number))
    return found


def _edge_losses(notes, directions, in_range, matches, kept, numbers) -> list[tuple[str, str, int]]:
    """Ties and slurs outside the range whose other end, inside it, was removed."""
    found = []
    for item in notes:
        if item.position in in_range:
            continue
        for kind, code in (("tie", "TIES_DROPPED"), ("slur", "SLURS_DROPPED")):
            for other in item.partners.get(kind, []):
                if other.position in in_range and not kept(other, kind):
                    number = numbers[item.position]
                    found.append((code, f"Measure {number} has a {kind} into the edited bars whose other end was removed.", number))
    for item in directions:
        if item.position in in_range:
            continue
        for other in item.partners.get("wedge", []):
            if other.position in in_range and not kept(other, "wedge"):
                number = numbers[item.position]
                found.append(("NOTATION_DROPPED", f"Measure {number} has a hairpin into the edited bars whose other end was removed.", number))
    return found


def _int(text: str | None) -> int | None:
    if text is None or not (match := _INTEGER.fullmatch(text.strip())):
        return None
    return int(match.group())
