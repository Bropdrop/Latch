#!/usr/bin/env python3
"""Build PayLatch's three-page review brief using ReportLab.

Run from any directory:
  python scripts/build-review-brief.py --output /absolute/path/PayLatch_Coinbase_Engineering_Brief.pdf

The editorial content is grounded in README.md, CODEX_HANDOFF.md, and
docs/SOURCE_NOTES.md. Counts and source revision come from verification/results.json.
"""

from __future__ import annotations

import argparse
import json
from reportlab.lib.utils import ImageReader
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph

ROOT = Path(__file__).resolve().parents[1]
NAVY = colors.HexColor('#112650')
COBALT = colors.HexColor('#2454E8')
INK = colors.HexColor('#263954')
MUTED = colors.HexColor('#60718B')
LINE = colors.HexColor('#DCE3EF')
TINT = colors.HexColor('#F0F4FF')
PALE = colors.HexColor('#F7F9FC')
GREEN = colors.HexColor('#176747')
AMBER = colors.HexColor('#8C5B05')
WHITE = colors.white
W, H = 612, 792
M = 42
CW = W - 2 * M

SOURCES = [
    ('Coinbase Wallet MCP', 'https://docs.cdp.coinbase.com/ai-agents/coinbase-for-agents/wallet-mcp'),
    ('x402 integration testing', 'https://docs.x402.org/guides/testing-your-x402-resource'),
    ('Circle USDC contract addresses', 'https://developers.circle.com/stablecoins/usdc-contract-addresses'),
]


def register_fonts():
    directory = Path('/usr/share/fonts/truetype/dejavu')
    for name, filename in [('PaySans', 'DejaVuSans.ttf'), ('PayBold', 'DejaVuSans-Bold.ttf'),
                           ('PayMono', 'DejaVuSansMono.ttf')]:
        path = directory / filename
        if not path.exists():
            raise SystemExit(f'Required font is unavailable: {path}')
        pdfmetrics.registerFont(TTFont(name, str(path)))
    pdfmetrics.registerFontFamily('PaySans', normal='PaySans', bold='PayBold')


def style(size=10.1, leading=None, color=INK, bold=False):
    return ParagraphStyle('p', fontName='PayBold' if bold else 'PaySans', fontSize=size,
                          leading=leading or size * 1.48, textColor=color, alignment=TA_LEFT,
                          spaceAfter=0, allowWidows=0, allowOrphans=0)


def paragraph(c, text, x, y, width, size=10.1, leading=None, color=INK, bold=False):
    item = Paragraph(text, style(size, leading, color, bold))
    _, height = item.wrap(width, 1000)
    item.drawOn(c, x, y - height)
    return y - height


def label(c, text, x, y, color=MUTED):
    c.setFillColor(color)
    c.setFont('PayBold', 8.2)
    c.drawString(x, y, text)


def heading(c, text, y, size=17.5):
    return paragraph(c, text, M, y, CW, size=size, leading=size * 1.2, color=NAVY, bold=True)


def header(c, page):
    c.setFillColor(COBALT)
    c.roundRect(M, H - 67, 31, 31, 6, stroke=0, fill=1)
    c.setStrokeColor(WHITE)
    c.setLineWidth(2.7)
    path = c.beginPath()
    path.moveTo(M + 10, H - 59)
    path.lineTo(M + 10, H - 43)
    path.lineTo(M + 18, H - 43)
    path.curveTo(M + 25, H - 43, M + 25, H - 53, M + 18, H - 53)
    path.lineTo(M + 10, H - 53)
    c.drawPath(path)
    c.setFillColor(NAVY)
    c.setFont('PayBold', 14.5)
    c.drawString(M + 42, H - 49, 'PAYLATCH')
    c.setFont('PaySans', 8.1)
    c.setFillColor(MUTED)
    c.drawString(M + 43, H - 63, 'by Ground Truth')
    c.setFont('PayBold', 8.1)
    c.drawRightString(W - M, H - 47, 'ENGINEERING REVIEW BRIEF')
    c.setFont('PaySans', 8.1)
    c.drawRightString(W - M, H - 62, '22 December 2026  |  v0.2.0')
    c.setStrokeColor(LINE)
    c.setLineWidth(.6)
    c.line(M, H - 82, W - M, H - 82)
    c.line(M, 48, W - M, 48)
    c.setFont('PaySans', 7.8)
    c.setFillColor(MUTED)
    c.drawString(M, 33, 'Independent integration study   /   David Boyd   /   Ground Truth')
    c.setFont('PayBold', 8)
    c.drawRightString(W - M, 33, f'{page} / 3')


def table(c, x, y, widths, headers, rows, size=9.3, pad=8):
    head_style = style(8.2, 11, MUTED, True)
    body_style = style(size, size * 1.43)
    first_style = style(size, size * 1.43, NAVY, True)
    all_rows = [headers] + rows
    for index, row in enumerate(all_rows):
        paragraphs = [Paragraph(str(value), head_style if index == 0 else first_style if col == 0 else body_style)
                      for col, value in enumerate(row)]
        heights = [p.wrap(widths[col] - 2 * pad, 1000)[1] for col, p in enumerate(paragraphs)]
        height = max(heights) + 2 * pad
        c.setFillColor(TINT if index == 0 else WHITE if index % 2 else PALE)
        c.rect(x, y - height, sum(widths), height, stroke=0, fill=1)
        for col, p in enumerate(paragraphs):
            p.drawOn(c, x + sum(widths[:col]) + pad, y - pad - heights[col])
        c.setStrokeColor(LINE)
        c.setLineWidth(.5)
        c.line(x, y - height, x + sum(widths), y - height)
        y -= height
    return y


def step(c, number, title, body, y):
    c.setFillColor(TINT)
    c.circle(M + 11, y - 11, 11, stroke=0, fill=1)
    c.setFillColor(COBALT)
    c.setFont('PayBold', 9)
    c.drawCentredString(M + 11, y - 14, str(number))
    end = paragraph(c, f'<b>{title}</b> {body}', M + 34, y, CW - 34, size=9.7, leading=14.3)
    return end - 10


def safe_page(y, page):
    if y < 61:
        raise RuntimeError(f'Page {page} content overflows its safe area: y={y:.1f}')


def page_one(c):
    header(c, 1)
    label(c, 'PAYMENT RECOVERY   /   WALLET MCP + x402', M, 687, COBALT)
    y = paragraph(c, 'The response disappeared.<br/><font color="#2454E8">Did the agent pay?</font>',
                  M, 669, CW, size=28, leading=33, color=NAVY, bold=True)
    y = paragraph(c, 'An agent buys a weather report for 10 USDC. The connection drops. Repeating the '
                  'purchase could charge the buyer twice. PayLatch keeps the original request open and '
                  'holds its budget while the agent checks what happened.', M, y - 12, CW,
                  size=11, leading=16) - 16

    # Show the simulation panel from the captured desktop run at its original aspect ratio.
    image = ImageReader(str(ROOT/'verification/timeout.png'))
    width, height = image.getSize()
    scale = CW / 1180
    h = 482 * scale
    c.saveState()
    path = c.beginPath()
    path.roundRect(M, y - h, CW, h, 8)
    c.clipPath(path,stroke=0,fill=0)
    c.drawImage(image, M - 130*scale, y - (height-204)*scale, width*scale, height*scale)
    c.restoreState()
    y -= h+15
    label(c, 'SYNTHETIC RUN    /    SECOND PURCHASE BLOCKED    /    10 USDC STILL RESERVED',M,y,COBALT)
    y = heading(c, 'See the decision change, one event at a time', y-21, 15.5)-10
    y = step(c,1,'Lose the response.', 'Open <b>Timeout, then late settlement</b> and select '
             '<b>Step event</b>. The payment becomes uncertain. The full 10 USDC stays reserved.', y)
    y = step(c,2,'Try a second purchase.', 'The original intent blocks the replacement. The refusal enters '
             'the timeline without increasing exposure.', y)
    y = step(c,3,'Find the original transfer.', 'Step twice. A matching receipt moves the hold into '
             'gross spend. The forecast is still missing.', y)
    y = step(c,4,'Recover the report.', 'Step once more. Open <b>Inspect JSON</b> and verify the six records. '
             'Replay checks the simulation. It cannot authenticate a real purchase.', y)
    safe_page(y,1)
    c.showPage()


def page_two(c):
    header(c,2)
    label(c,'ENGINEERING MODEL   /   LOCAL FAILURE TESTS',M,687,COBALT)
    y = heading(c,'The purchase record survives a restart',668,21)-12
    y = paragraph(c,'Five workers race for a budget that fits two purchases. Two succeed. Three workers '
                  'then compete to claim one of those purchases. Only one succeeds. In a separate test the '
                  'worker dies immediately after the claim commits. A restarted worker cannot claim it again.',
                  M,y,CW,size=10.4,leading=15.2)-17
    y = table(c,M,y,[122,CW-122],['DECISION','EVIDENCE OR CONTROL'],[
        ['Can this agent spend?', 'One SQLite file binds an intent to a request, exact terms and a policy version. '
         'The writer checks the shared budget and expiry inside an immediate transaction.'],
        ['Did payment occur?', 'An eligible Wallet MCP status and transaction reference trigger a separate '
         'check of the chain, token contract, parties, amount, receipt, block and depth.'],
        ['Did delivery occur?', 'A participating seller must match the original job, request, intent, resource '
         'and transfer. A missing or expired result leaves the payment record intact.'],
        ['What about refunds?', 'The lab requires a linked reverse transfer. Gross spend remains in the '
         'rolling budget for 24 hours after confirmation, including after a full refund.']
    ],size=9.5,pad=7)-21
    y = heading(c,'The recovery trace',y,16)-7
    y = paragraph(c,'Run <font face="PayMono" size="9">node scripts/recover-purchase.mjs</font>. '
                  'The simulation closes and reopens SQLite before processing the receipt. '
                  'The seller receives only two GET requests, for job status and the purchased result.',M,y,CW)-12
    y = table(c,M,y,[183,82,95,168],['ORIGINAL REQUEST','HELD','SPENT','DELIVERY'],[
        ['After restart','10 USDC','0 USDC','Missing'],
        ['After matching receipt','0 USDC','10 USDC','Missing'],
        ['After seller lookup','0 USDC','10 USDC','Received']
    ],size=9.3,pad=5.5)-18
    label(c,'WHY THE HOLD CAN REMAIN OPEN',M,y,COBALT)
    y = paragraph(c,'A crash can occur between recording a claim and sending an instruction. Local '
                  'uniqueness can prevent a second claim, but independent evidence is needed to determine whether '
                  'the first one executed. The coordinator preserves that uncertainty. Its claims are '
                  'synthetic and it has no payment submission path.', M,y-10,CW,size=9.6,leading=14)
    safe_page(y,2)
    c.showPage()


def page_three(c,record):
    header(c,3)
    label(c,'REVIEW REQUEST   /   COINBASE DEVELOPER PLATFORM',M,687,COBALT)
    y = heading(c,'One seller. One dropped response.',668,21)-12
    y = paragraph(c,'Could the Wallet MCP and x402 teams help validate one fixed-price Base Sepolia '
                  'purchase with a cooperating seller? The goal is to identify which original records an '
                  'operator can safely read after the connection drops.',M,y,CW,size=10.5,leading=15)-16
    for i,(key,caption) in enumerate([('tests','Core functional tests'),('safeTests','Isolated Safe tests')]):
        x = M + i*(CW+12)/2
        c.setFillColor(TINT)
        c.roundRect(x,y-65,(CW-12)/2,65,8,stroke=0,fill=1)
        data=record[key]
        paragraph(c,f'{data["passed"]}/{data["total"]}',x+14,y-6,200,size=21,leading=27,color=COBALT,bold=True)
        paragraph(c,caption+' passed',x+14,y-36,220,size=9.7,leading=14,color=NAVY,bold=True)
    y -= 81
    probe=json.loads((ROOT/'verification/network.json').read_text())
    y = table(c,M,y,[114, CW-114],['CHECK','WHAT THE RUN ESTABLISHES'],[
        ['Lab and coordinator','Eight simulated cases replayed at desktop and phone widths. Local workers '
         'tested concurrency, event conflicts and recovery after a forced process exit.'],
        ['Wallet MCP','The official MCP SDK queried a local test server. An authenticated Coinbase '
         'session and an authorized payment reference remain untested.'],
        ['Base Sepolia',f'One public RPC returned chain 84532 and block {int(probe["blockNumber"]):,}. '
         'The probe checked no payment, confirmation policy or independent consensus.'],
        ['Safe 1.5.0','An in-memory EVM exercised a single-use module with a synthetic token. The harness '
         'simulated owner approval. Other accounts, signers and allowances remain separate.']
    ],size=9.25,pad=6.5)-16
    y = heading(c,'Two questions for engineering',y,15)-8
    y = paragraph(c,'<b>Identity.</b> Which approval-based x402 requests expose a stable transaction hash '
                  'and status bound to the original provider request?',M,y,CW,size=9.7,leading=13.5)-6
    y = paragraph(c,'<b>Delivery.</b> Can a buyer retrieve a cached result through a call that cannot submit '
                  'a first payment? PayLatch avoids completion calls that might pay.',M,y,CW,size=9.7,leading=13.5)-15
    label(c,'REPRODUCE WITH NODE 24   /   SOURCE REVISION '+record['sourceRevision'][:12],M,y,COBALT)
    y -= 9
    c.setFillColor(NAVY)
    c.roundRect(M,y-50,CW,50,6,stroke=0,fill=1)
    c.setFillColor(WHITE)
    c.setFont('PayMono',8.4)
    for i,cmd in enumerate(['node scripts/check-review.mjs','node --test tests/*.test.mjs',
                            'python3 -m http.server 3000 --directory dist']):
        c.drawString(M+12,y-14-i*12.5,cmd)
    y -= 61
    links=[('Source and evidence','https://github.com/Bropdrop/Latch')]+SOURCES[:2]
    y = paragraph(c,' &nbsp; / &nbsp; '.join(f'<link href="{url}" color="#2454E8">{name}</link>' for name,url in links),
                  M,y,CW,size=9,leading=12)
    safe_page(y,3)
    c.showPage()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'dist/PayLatch_Coinbase_Engineering_Brief.pdf')
    parser.add_argument('--record',type=Path,default=ROOT/'verification/results.json')
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True,exist_ok=True)
    register_fonts()
    doc=canvas.Canvas(str(args.output),pagesize=(W,H),pageCompression=1,invariant=True)
    doc.setTitle('PayLatch | Coinbase engineering brief')
    doc.setAuthor('David Boyd / Ground Truth')
    doc.setSubject('A synthetic purchase, original-request recovery and evidence boundaries')
    page_one(doc)
    page_two(doc)
    page_three(doc,json.loads(args.record.read_text()))
    doc.save()
    print(args.output)
