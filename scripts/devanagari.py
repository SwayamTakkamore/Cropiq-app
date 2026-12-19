"""Devanagari → Latin transliteration, for searching village names.

The portal serves village names in Devanagari only. A judge, a demo operator
or an English-keyboard farmer needs to be able to type "umred" and find उमरेड,
so every village carries a Latin form and search keys computed here at import
time.

This is deliberately not a scholarly romanisation. It exists so that substring
matching works, so it favours the spellings people actually type over
diacritical correctness.

The part that earns its keep is **schwa deletion**. A consonant in Devanagari
carries an inherent "a" that Marathi does not pronounce in most positions:
उमरेड is written u-ma-re-ḍa but said "Umred". Transliterating literally gives
"umared", which nobody types and no substring search recovers. The classic
rule — drop the word-final schwa, and drop the penultimate one when it is not
word-initial — is applied here, and both the deleted and undeleted spellings
are kept as search keys so a near miss still matches.
"""

import re
import unicodedata

VIRAMA = "्"
NUKTA = "़"
ANUSVARA = "ं"
CHANDRABINDU = "ँ"
VISARGA = "ः"

# Independent vowels — a vowel that opens a syllable.
VOWELS = {
    "अ": "a", "आ": "aa", "इ": "i", "ई": "ee", "उ": "u", "ऊ": "oo",
    "ऋ": "ri", "ॠ": "ri", "ऌ": "li", "ए": "e", "ऐ": "ai", "ओ": "o",
    "औ": "au", "ऑ": "o", "ऍ": "e",
}

# Dependent vowel signs (matras) — the same vowels bound to a consonant.
MATRAS = {
    "ा": "aa", "ि": "i", "ी": "ee", "ु": "u",
    "ू": "oo", "ृ": "ri", "ॄ": "ri", "ॅ": "e",
    "ॆ": "e", "े": "e", "ै": "ai", "ॉ": "o",
    "ॊ": "o", "ो": "o", "ौ": "au",
}

CONSONANTS = {
    "क": "k", "ख": "kh", "ग": "g", "घ": "gh", "ङ": "ng",
    "च": "ch", "छ": "chh", "ज": "j", "झ": "jh", "ञ": "ny",
    "ट": "t", "ठ": "th", "ड": "d", "ढ": "dh", "ण": "n",
    "त": "t", "थ": "th", "द": "d", "ध": "dh", "न": "n",
    "प": "p", "फ": "ph", "ब": "b", "भ": "bh", "म": "m",
    "य": "y", "र": "r", "ल": "l", "ळ": "l", "व": "v",
    "श": "sh", "ष": "sh", "स": "s", "ह": "h",
    # Nukta forms, which Unicode also encodes as base + U+093C.
    "क़": "q", "ख़": "kh", "ग़": "g", "ज़": "z", "ड़": "r",
    "ढ़": "rh", "फ़": "f", "य़": "y",
}

DIGITS = {chr(0x0966 + i): str(i) for i in range(10)}

DEVANAGARI = re.compile(r"[ऀ-ॿ]+")


class _Syllable:
    __slots__ = ("onset", "vowel", "inherent", "coda")

    def __init__(self, onset: str, vowel: str, inherent: bool):
        self.onset = onset      # consonant cluster, may be ""
        self.vowel = vowel      # "" once a schwa has been deleted
        self.inherent = inherent  # the vowel is an unwritten "a"
        self.coda = ""          # anusvara / visarga, which never delete

    def text(self) -> str:
        return f"{self.onset}{self.vowel}{self.coda}"


def _syllabify(word: str) -> list[_Syllable]:
    """Splits one Devanagari word into syllables, keeping clusters together."""
    syllables: list[_Syllable] = []
    pending_onset = ""
    i, n = 0, len(word)

    while i < n:
        ch = word[i]

        if ch in CONSONANTS:
            pending_onset += CONSONANTS[ch]
            i += 1
            if i < n and word[i] == NUKTA:
                i += 1
            if i < n and word[i] == VIRAMA:
                # Dead consonant — it joins the next syllable's onset rather
                # than becoming a syllable of its own.
                i += 1
                continue
            if i < n and word[i] in MATRAS:
                syllables.append(_Syllable(pending_onset, MATRAS[word[i]], False))
                i += 1
            else:
                syllables.append(_Syllable(pending_onset, "a", True))
            pending_onset = ""
            continue

        if ch in VOWELS:
            syllables.append(_Syllable(pending_onset, VOWELS[ch], False))
            pending_onset = ""
            i += 1
            continue

        if ch in MATRAS:
            # A matra with no consonant before it is malformed; take the vowel
            # rather than dropping the character silently.
            syllables.append(_Syllable(pending_onset, MATRAS[ch], False))
            pending_onset = ""
            i += 1
            continue

        if ch in (ANUSVARA, CHANDRABINDU, VISARGA):
            mark = "h" if ch == VISARGA else "n"
            if syllables:
                syllables[-1].coda += mark
            else:
                syllables.append(_Syllable("", mark, False))
            i += 1
            continue

        if ch in DIGITS:
            syllables.append(_Syllable("", DIGITS[ch], False))
            i += 1
            continue

        # Virama with nothing to attach to, avagraha, stray combining marks.
        i += 1

    if pending_onset:
        syllables.append(_Syllable(pending_onset, "", False))
    return syllables


def _delete_schwas(syllables: list[_Syllable]) -> None:
    """Applies Marathi/Hindi schwa deletion in place.

    Right to left, an inherent vowel is dropped unless one of three things
    protects it:

      * it is word-initial — deleting it leaves an unpronounceable cluster
      * the previous syllable already lost its vowel — two deletions in a row
        pile three or more consonants together and match nothing
      * the next syllable is a bare vowel — that is a hiatus like सालई
        (sa-la-ee), where the schwa is carrying the sequence

    Right to left matters: नागपूर is na-ga-poo-ra, so the schwa that has to go
    is third from the end. A single penultimate rule gets "nagapur"; this gets
    "nagpur". Anything more aggressive is lexically conditioned and needs a
    dictionary, which is why the literal spelling is kept as a second key.
    """
    if len(syllables) < 2:
        return

    for i in range(len(syllables) - 1, 0, -1):
        syllable = syllables[i]
        if not syllable.inherent or not syllable.onset or not syllable.vowel:
            continue
        if not syllables[i - 1].vowel:
            continue
        if i + 1 < len(syllables) and not syllables[i + 1].onset:
            continue
        syllable.vowel = ""


def _transliterate_word(word: str, schwa_deletion: bool) -> str:
    syllables = _syllabify(word)
    if schwa_deletion:
        _delete_schwas(syllables)
    return "".join(s.text() for s in syllables)


def transliterate(text: str, schwa_deletion: bool = True) -> str:
    """Devanagari → readable Latin. Non-Devanagari characters pass through."""
    if not text:
        return ""
    # Compose nukta sequences so ड + ़ is looked up as ड़ rather than as ड.
    text = unicodedata.normalize("NFC", text)
    out = DEVANAGARI.sub(lambda m: _transliterate_word(m.group(0), schwa_deletion), text)
    # गाव / गांव is "gaon" in every romanised Indian village name; the literal
    # "gaav" is defensible but it is not what anyone types.
    out = re.sub(r"gaanv|gaav", "gaon", out)
    return out.strip()


def _collapse(s: str) -> str:
    for long_form, short in (("aa", "a"), ("ee", "i"), ("oo", "u"), ("ii", "i"), ("uu", "u")):
        s = s.replace(long_form, short)
    return re.sub(r"[^a-z0-9]", "", s)


def search_keys(text: str) -> list[str]:
    """Forgiving keys for substring matching.

    Both the schwa-deleted and the literal spelling are returned, because the
    deletion rule is a heuristic: "Khapri" and "Khapari" are both plausible
    things to type for खापरी, and a search should not have to guess which.
    """
    keys = {
        _collapse(transliterate(text, schwa_deletion=True).lower()),
        _collapse(transliterate(text, schwa_deletion=False).lower()),
    }
    return sorted(k for k in keys if k)


def normalise_query(text: str) -> str:
    """Reduces a user's typed query to the same alphabet as the search keys."""
    return _collapse(text.lower())


def title_case(latin: str) -> str:
    """Capitalises each word, leaving bracketed qualifiers intact."""
    return re.sub(r"(?<![a-z])[a-z]", lambda m: m.group(0).upper(), latin)


def display_name(devanagari: str) -> str:
    """The Latin form shown in the UI beside the Devanagari original."""
    latin = transliterate(devanagari, schwa_deletion=True)
    # Long vowels read as noise in a place name: "Khaapree" is harder to
    # recognise than "Khapri", and the Devanagari is displayed alongside for
    # anyone who needs the exact spelling.
    for long_form, short in (("aa", "a"), ("ee", "i"), ("oo", "u")):
        latin = latin.replace(long_form, short)
    return title_case(latin)
