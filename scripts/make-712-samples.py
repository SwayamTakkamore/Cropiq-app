#!/usr/bin/env python3
"""Generates 7/12 extract specimens in the Mahabhulekh layout.

    python3 scripts/make-712-samples.py --count 25

A 7/12 extract (सातबारा उतारा) is two documents on two pages. Village Form VII
carries the holding — the sub-classified area block, assessment, khata holders
and other rights — and Village Form XII carries the crop inspection register
with its numbered columns. The layout here follows a real signed extract from
the Maharashtra land-records portal rather than a simplified table, because the
app parses these and a parser that only works on a tidy layout is not worth
much.

Every field is read from the imported land record for one real Umred parcel:
village, survey number, area, pot kharaba, khata number and the holder's name.
Holder names were invented at first, which meant every specimen disagreed with
the parcel it named — the app would resolve the gat number to real ground held
by someone else. The extract has to be internally consistent to be worth
testing against, so the record's own `owner_names` are printed.

That data is public: a 7/12 extract is issued to anyone who asks for a survey
number, which is why the taluka is downloadable at all. It is still real
people's names attached to real land, so these files are demo fixtures and not
something to publish.

The crop register, mutation numbers, tenure and assessment are generated — the
cadastral export does not carry them.

Every page carries a specimen mark. A real 7/12 is what a bank lends against
and what a tehsildar acts on, so a test fixture needs the right shape, not the
ability to pass as an issued record.

Rendered through headless Chromium: Devanagari needs real text shaping, which
a PDF canvas library will not do correctly.
"""

import argparse
import html
import os
import random
import re
import subprocess
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

# Vidarbha's actual rotation: cotton and soybean through kharif, wheat and
# gram through rabi.
KHARIF = ["कापूस", "सोयाबीन", "तूर", "ज्वारी", "भात"]
RABI = ["गहू", "हरभरा", "जवस"]
IRRIGATION_SOURCE = ["विहीर", "बोअरवेल", "कालवा"]
TENURE = ["भोगवटादार वर्ग - १", "भोगवटादार वर्ग - २"]


def parse_args():
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("--count", type=int, default=25)
    p.add_argument("--out", default="samples/712")
    p.add_argument("--seed", type=int, default=7)
    p.add_argument("--mongo-uri", default=os.getenv("MONGODB_URI", ""))
    p.add_argument("--db", default=os.getenv("MONGODB_DB", "cropiq"))
    return p.parse_args()


def load_env_uri() -> str:
    env = Path(__file__).resolve().parents[1] / ".env"
    if env.is_file():
        for line in env.read_text().splitlines():
            if line.startswith("MONGODB_URI="):
                return line.split("=", 1)[1].strip()
    return ""


def hectare_are(ha: float) -> str:
    """Maharashtra records write area as hectare.are, not decimal hectares."""
    whole = int(ha)
    are = int(round((ha - whole) * 100))
    if are == 100:
        whole, are = whole + 1, 0
    return f"{whole}.{are:02d}"


def dev(text) -> str:
    """Devanagari numerals. A farmer's copy reads १९२, not 192."""
    return str(text).translate(str.maketrans("0123456789", "०१२३४५६७८९"))


CSS = """
@page { size: 216mm 345mm; margin: 9mm; }
* { box-sizing: border-box; }
html, body { margin: 0; }
body {
  font-family: "Noto Sans Devanagari", "Noto Sans", sans-serif;
  font-size: 7.4pt; color: #1b1b30;
}
.page { border: 1.3px solid #1b1b30; padding: 6px 8px 8px; position: relative;
        min-height: 322mm; display: flex; flex-direction: column; }
.page.second { page-break-before: always; }
.emblem { text-align: center; font-size: 6.8pt; letter-spacing: .08em; }
h1 { font-size: 10.5pt; text-align: center; margin: 1px 0 0; font-weight: 700; }
.act { text-align: center; font-size: 7pt; margin: 2px 0 5px; }
.meta { display: flex; justify-content: space-between; font-size: 7.8pt;
        border-top: 1px solid #1b1b30; border-bottom: 1px solid #1b1b30;
        padding: 3px 2px; }
.line { display: flex; justify-content: space-between; font-size: 7.6pt;
        padding: 3px 2px; border-bottom: 1px solid #1b1b30; }
table { width: 100%; border-collapse: collapse; }
th, td { border: 1px solid #1b1b30; padding: 2px 3px; vertical-align: top;
         font-weight: 400; }
th { font-weight: 600; text-align: center; font-size: 6.9pt; }
.colno td { text-align: center; font-size: 6.4pt; padding: 1px; }
.n { text-align: center; }
/* Form VII's left column: a stack of label/value pairs, as in the original,
   rather than a nested table. */
.areas { font-size: 7pt; line-height: 1.7; }
.areas .row { display: flex; justify-content: space-between; gap: 8px; }
.areas .sec { font-weight: 600; margin-top: 5px; }
.holders td { border-left: none; border-right: none; }
.holders tr:first-child td { border-top: none; }
.foot { margin-top: auto; padding-top: 5px; font-size: 6.3pt; color: #46465e;
        border-top: 1px solid #1b1b30; display: flex; justify-content: space-between; }
.stamp { position: absolute; top: 45%; left: 50%; font-size: 26pt; font-weight: 700;
         color: rgba(70,70,120,.12); transform: translate(-50%,-50%);
         letter-spacing: .18em; white-space: nowrap; }
.note { font-size: 6.5pt; color: #46465e; margin-top: 4px; line-height: 1.5; }
/* The original's ruled box runs the height of the sheet, with the crop rows
   at the top and the rest ruled but empty. */
.filler td { height: 470px; }
"""


def form_seven(r: dict) -> str:
    e = html.escape
    holders = "".join(f"<div>{e(name)}</div>" for name in r["holders"])
    old = " ".join(f"({m['no']})" for m in r["mutations"])
    return f"""
<div class="page">
  <div class="stamp">नमुना · SPECIMEN</div>
  <div class="emblem">महाराष्ट्र शासन</div>
  <h1>गाव नमुना सात ( अधिकार अभिलेख पत्रक )</h1>
  <div class="act">[ महाराष्ट्र जमीन महसूल अधिकार अभिलेख आणि नोंदवह्या (तयार करणे व सुस्थितीत ठेवणे)
    नियम १९७१ यातील नियम ३,५,६ आणि ७ ]</div>

  <div class="meta">
    <span>गाव :- <b>{e(r['village'])}</b> ({e(r['village_code_short'])})</span>
    <span>तालुका :- <b>{e(r['taluka'])}</b></span>
    <span>जिल्हा :- <b>{e(r['district'])}</b></span>
  </div>
  <div class="line">
    <span>गट क्रमांक व उपविभाग &nbsp;&nbsp; <b>{e(r['survey_no'])}</b></span>
    <span>शेताचे स्थानिक नाव</span>
  </div>
  <div class="line">
    <span>भूधारणा पद्धती &nbsp;&nbsp; <b>{e(r['tenure'])}</b></span>
  </div>

  <table>
    <tr>
      <th style="width:23%">क्षेत्र, एकक व आकारणी</th>
      <th style="width:8%">खाते क्र.</th>
      <th style="width:22%">भोगवटादाराचे नाव</th>
      <th style="width:9%">क्षेत्र</th>
      <th style="width:7%">आकार</th>
      <th style="width:6%">पो.ख.</th>
      <th style="width:8%">फेरफार क्र.</th>
      <th>कूळ, खंड व इतर अधिकार</th>
    </tr>
    <tr>
      <td style="height:560px">
        <div class="areas">
          <div class="row"><span>शेताचे एकक</span><span><b>हे.आर.चौ.मी.</b></span></div>
          <div class="sec">अ) लागवड योग्य क्षेत्र</div>
          <div class="row"><span>जिराइत</span><span>{e(r['dry'])}</span></div>
          <div class="row"><span>बागाइत</span><span>{e(r['irrigated'])}</span></div>
          <div class="row"><span>तरी</span><span>—</span></div>
          <div class="row"><span><b>ला.यो. क्षेत्र</b></span><span><b>{e(r['cultivable'])}</b></span></div>
          <div class="sec">ब) पोटखराब क्षेत्र</div>
          <div class="row"><span>(लागवड अयोग्य)</span><span></span></div>
          <div class="row"><span>वर्ग (अ)</span><span>{e(r['kharaba'])}</span></div>
          <div class="row"><span>वर्ग (ब)</span><span>—</span></div>
          <div class="row"><span><b>पो.ख. क्षेत्र</b></span><span><b>{e(r['kharaba'])}</b></span></div>
          <div class="sec row"><span>एकूण क्षेत्र</span><span><b>{e(r['area_total'])}</b></span></div>
          <div class="row"><span>आकारणी</span><span>{e(r['assessment'])}</span></div>
          <div class="row"><span>जुडी किंवा विशेष आकारणी</span><span>—</span></div>
        </div>
      </td>
      <td class="n">{e(r['khata'])}</td>
      <td>
        {holders}
        <div style="margin-top:22px">------ सामाईक क्षेत्र ------</div>
      </td>
      <td class="n">{e(r['area_total'])}<div style="margin-top:22px">{e(r['area_total'])}</div></td>
      <td class="n">{e(r['assessment'])}<div style="margin-top:22px">{e(r['assessment'])}</div></td>
      <td class="n">{e(r['kharaba'])}</td>
      <td class="n">({e(r['mutations'][0]['no'])})</td>
      <td>
        <div>कुळाचे नाव व खंड</div>
        <div style="margin-top:18px">इतर अधिकार : <b>{e(r['other_rights'])}</b></div>
        <div style="margin-top:18px">प्रलंबित फेरफार : <b>निरंक</b></div>
        <div style="margin-top:18px">शेवटचा फेरफार क्रमांक : {e(r['mutations'][0]['no'])}<br>
          व दिनांक : {e(r['mutations'][0]['date'])}</div>
      </td>
    </tr>
  </table>

  <table style="border-top:none">
    <tr>
      <td style="width:70%">जुने फेरफार क्र. : {e(old)}</td>
      <td>सीमा आणि भूमापन चिन्हे</td>
    </tr>
  </table>

  <div class="foot">
    <span>नमुना · SPECIMEN — संगणकाद्वारे चाचणीसाठी तयार. स्वाक्षरी नाही, शिक्का नाही.</span>
    <span>पृष्ठ क्र. १/२</span>
  </div>
</div>"""


def form_twelve(r: dict) -> str:
    e = html.escape
    rows = "".join(
        f"""<tr>
          <td class='n'>{e(c['year'])}</td><td class='n'>{e(c['season'])}</td>
          <td class='n'>{e(r['khata'])}</td><td></td><td></td><td></td>
          <td class='n'>{e(c['crop'])}</td><td class='n'>{e(c['wet'])}</td>
          <td class='n'>{e(c['dry_area'])}</td>
          <td class='n'>{e(c['crop2'])}</td><td class='n'>—</td>
          <td class='n'>{e(c['area2'])}</td>
          <td class='n'>—</td><td class='n'>—</td>
          <td class='n'>{e(c['source'])}</td><td></td>
        </tr>"""
        for c in r["crops"]
    )
    return f"""
<div class="page second">
  <div class="stamp">नमुना · SPECIMEN</div>
  <div class="emblem">महाराष्ट्र शासन</div>
  <h1>गाव नमुना बारा ( पिकांची नोंदवही )</h1>
  <div class="act">[ महाराष्ट्र जमीन महसूल अधिकार अभिलेख आणि नोंदवह्या (तयार करणे व सुस्थितीत ठेवणे)
    नियम १९७१ यातील नियम २९ ]</div>

  <div class="meta">
    <span>गाव :- <b>{e(r['village'])}</b> ({e(r['village_code_short'])})</span>
    <span>तालुका :- <b>{e(r['taluka'])}</b></span>
    <span>जिल्हा :- <b>{e(r['district'])}</b></span>
  </div>
  <div class="line">
    <span>गट क्रमांक व उपविभाग &nbsp;&nbsp; <b>{e(r['survey_no'])}</b></span>
  </div>

  <table>
    <tr>
      <th rowspan="3" style="width:6%">वर्ष</th>
      <th rowspan="3" style="width:6%">हंगाम</th>
      <th rowspan="3" style="width:7%">खाते<br>क्रमांक</th>
      <th colspan="9">पिकाखालील क्षेत्राचा तपशील</th>
      <th colspan="2" rowspan="2">लागवडीसाठी उपलब्ध<br>नसलेली जमीन</th>
      <th rowspan="2" style="width:8%">जल सिंचनाचे<br>साधन</th>
      <th rowspan="3" style="width:6%">शेरा</th>
    </tr>
    <tr>
      <th colspan="6">निर्भेळ पिकाखालील क्षेत्र</th>
      <th colspan="3">मिश्र पिकाखालील क्षेत्र</th>
    </tr>
    <tr>
      <th colspan="3">पडक पिके व प्रयोगाखालील क्षेत्र</th>
      <th>पिकाचे<br>नाव</th><th>जल<br>सिंचित</th><th>अजल<br>सिंचित</th>
      <th>पिकाचे<br>नाव</th><th>जल<br>सिंचित</th><th>अजल<br>सिंचित</th>
      <th>स्वरूप</th><th>क्षेत्र</th>
      <th></th>
    </tr>
    <tr class="colno">
      <td>(१)</td><td>(२)</td><td>(३)</td><td>(४)</td><td>(५)</td><td>(६)</td>
      <td>(७)</td><td>(८)</td><td>(९)</td><td>(१०)</td><td>(११)</td><td>(१२)</td>
      <td>(१३)</td><td>(१४)</td><td>(१५)</td><td>(१६)</td>
    </tr>
    {rows}
    <tr class="filler">
      <td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>
      <td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>
    </tr>
  </table>

  <div class="note">
    टीप :- "५" मिश्रपिकाचा संकेत क्रमांक, "६" जल सिंचित, "७" अजल सिंचित.
    क्षेत्र हेक्टर-आर मध्ये.
  </div>

  <div class="foot">
    <span>नमुना · SPECIMEN — संगणकाद्वारे चाचणीसाठी तयार. अधिकृत उतारा
      mahabhulekh.maharashtra.gov.in वरून मिळेल.</span>
    <span>पृष्ठ क्र. २/२</span>
  </div>
</div>"""


def build_html(r: dict) -> str:
    return (
        '<!doctype html><html lang="mr"><head><meta charset="utf-8">'
        f"<style>{CSS}</style></head><body>"
        f"{form_seven(r)}{form_twelve(r)}"
        "</body></html>"
    )


def render(html_text: str, out_pdf: Path) -> None:
    chromium = (
        "/usr/bin/chromium" if Path("/usr/bin/chromium").exists() else "/usr/bin/google-chrome"
    )
    with tempfile.NamedTemporaryFile("w", suffix=".html", delete=False, encoding="utf-8") as fh:
        fh.write(html_text)
        src = fh.name
    try:
        subprocess.run(
            [chromium, "--headless", "--disable-gpu", "--no-sandbox",
             "--no-pdf-header-footer", f"--print-to-pdf={out_pdf}", f"file://{src}"],
            check=True, capture_output=True, timeout=90,
        )
    finally:
        os.unlink(src)


# A good share of Umred's parcels are held by the state, the forest
# department, a tank, a road, or Western Coalfields. They are genuine records
# but not farmers, and an insurance demo built on one makes no sense.
INSTITUTIONAL = (
    "शासन", "सरकार", "विभाग", "तलाव", "रस्‍ते", "रस्ते", "सडक", "महसुल", "महसूल",
    "ग्रामपंचायत", "नगरपरिषद", "जिल्हा", "महामंडळ", "कंपनी", "प्रोजेक्ट",
    "डब्‍ल्‍यु", "डब्लू", "डब्‍लु", "सी.एल", "सि. एल", "बँक", "संस्था", "मंडळ",
    "विद्यालय", "मंदिर", "देवस्थान", "पाणीपुरवठा", "स्मशान", "गायरान",
)


def is_individual(name: str) -> bool:
    """Is this holder a person rather than a department or a company?

    Two tests, because either alone lets the other kind through: no
    institutional word anywhere, and a shape that looks like a Marathi
    personal name — two to four Devanagari words, no Latin script.
    """
    if any(marker in name for marker in INSTITUTIONAL):
        return False
    if re.search(r"[A-Za-z]", name):
        return False
    words = name.split()
    return 2 <= len(words) <= 4 and all(re.fullmatch(r"[ऀ-ॿ.]+", w) for w in words)


def main() -> int:
    from pymongo import MongoClient

    args = parse_args()
    rng = random.Random(args.seed)
    uri = args.mongo_uri or load_env_uri()
    if not uri:
        print("No MONGODB_URI.", file=sys.stderr)
        return 1
    db = MongoClient(uri, serverSelectionTimeoutMS=20_000)[args.db]

    candidates = list(db.cadastral_plots.aggregate([
        {"$match": {"kind": "parcel", "n_owners": 1, "survey_no": {"$ne": None},
                    "area_ha": {"$gte": 0.4, "$lte": 6.0},
                    # The holder is printed from the record, so a parcel
                    # without one cannot produce a usable extract.
                    "owner_names.0": {"$exists": True}}},
        {"$sample": {"size": args.count * 6}},
    ]))
    candidates = [
        c for c in candidates
        if all(is_individual(" ".join(str(n).split())) for n in (c.get("owner_names") or []))
    ]
    by_village: dict = {}
    for c in candidates:
        by_village.setdefault(c["village_code"], []).append(c)
    picked = []
    for village in sorted(by_village, key=lambda v: -len(by_village[v])):
        picked.append(rng.choice(by_village[village]))
        if len(picked) >= args.count:
            break
    for c in candidates:
        if len(picked) >= args.count:
            break
        if c not in picked:
            picked.append(c)

    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    today = date.today()
    print(f"→ {len(picked)} two-page extracts into {out_dir}")

    for i, plot in enumerate(picked, 1):
        survey = str(plot["survey_no"])
        geom_ha = float(plot.get("area_ha") or 0)
        kharaba = float(plot.get("pot_kharaba_ha") or 0)
        reported = plot.get("area_reported_ha")
        cultivable = float(reported) if reported not in (None, 0) else max(geom_ha - kharaba, 0.05)
        # A Vidarbha smallholding is mostly rainfed; a minority has a well.
        irrigated = round(cultivable * rng.choice([0.0, 0.0, 0.0, 0.3, 0.5]), 2)
        dry = max(cultivable - irrigated, 0.0)

        crops = []
        for k in range(3):
            year = today.year - (2 - k)
            wet = hectare_are(irrigated) if irrigated else "—"
            crops.append({
                "year": dev(f"{year - 1}-{str(year)[2:]}"),
                "season": "खरीप",
                "crop": rng.choice(KHARIF),
                "wet": dev(wet) if irrigated else "—",
                "dry_area": dev(hectare_are(dry)),
                "crop2": rng.choice(RABI),
                "area2": dev(hectare_are(cultivable * rng.uniform(0.4, 0.8))),
                "source": rng.choice(IRRIGATION_SOURCE) if irrigated else "—",
            })

        mutations = [
            {
                "no": dev(rng.randint(1200, 9800)),
                "date": dev((today - timedelta(days=rng.randint(400, 5200))).strftime("%d-%m-%Y")),
            }
            for _ in range(rng.randint(2, 4))
        ]

        # The record stores names with the portal's double spacing.
        holders = [" ".join(str(n).split()) for n in (plot.get("owner_names") or []) if str(n).strip()]
        if not holders or not all(is_individual(h) for h in holders):
            continue
        khata_numbers = [str(k) for k in (plot.get("khata_no") or []) if str(k).strip()]
        khata = khata_numbers[0] if khata_numbers else str(rng.randint(101, 899))

        village_name = plot.get("village_name") or plot["village_code"]
        record = {
            "village": village_name,
            "village_code_short": dev(str(plot.get("village_code", ""))[-6:]),
            "taluka": plot.get("taluka_name", "उमरेड"),
            "district": "नागपूर",
            "survey_no": dev(survey),
            "tenure": rng.choice(TENURE),
            "dry": dev(hectare_are(dry)),
            "irrigated": dev(hectare_are(irrigated)) if irrigated else "—",
            "cultivable": dev(hectare_are(cultivable)),
            "kharaba": dev(hectare_are(kharaba)),
            "area_total": dev(hectare_are(cultivable + kharaba)),
            "assessment": dev(f"{rng.randint(2, 40)}.{rng.randint(0, 99):02d}"),
            # Holder and khata come from the land record for this exact survey
            # number. Inventing them made every specimen disagree with the
            # parcel it names, which is the one thing the demo has to get
            # right: upload the extract, and the name on it is the name the
            # record holds for that gat number.
            "khata": dev(khata),
            "holders": holders,
            "other_rights": rng.choice(["निरंक", "निरंक", "निरंक", "विहीर — स्वतःची"]),
            "mutations": mutations,
            "crops": crops,
        }

        stem = f"712-{plot.get('village_name_en', 'village')}-gat-{survey.replace('/', '-')}"
        stem = "".join(c for c in stem.replace(" ", "_") if c.isalnum() or c in "-_")
        out_pdf = out_dir / f"{stem}.pdf"
        render(build_html(record), out_pdf)
        print(f"  [{i:2}/{len(picked)}] {plot.get('village_name_en','?'):16} "
              f"gat {survey:>7}  {record['holders'][0]}")

    print(f"\n✓ {len(picked)} two-page extracts written to {out_dir}")
    print("  Holder, khata, village, survey number and area all come from the land record.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
