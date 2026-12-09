#!/usr/bin/env python3
"""Extract a cited table or measure two spans in a local reference figure."""
import argparse
import hashlib
from html.parser import HTMLParser
import math
from pathlib import Path
import re
import shutil
import subprocess
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
import json
import io
import tempfile


class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hidden = 0
        self.text = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script","style"):self.hidden+=1
        if tag in ("tr","p","li","h1","h2","h3","br"):self.text.append("\n")
        if tag in ("td","th"):self.text.append(" | ")

    def handle_endtag(self, tag):
        if tag in ("script","style"):self.hidden=max(0,self.hidden-1)
        if tag in ("tr","p","li"):self.text.append("\n")

    def handle_data(self, data):
        if not self.hidden:self.text.append(data)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    cmd=parser.add_subparsers(dest="mode",required=True)
    table=cmd.add_parser("find",help="Locate a measurement in a public web page, PDF or local text file")
    table.add_argument("source")
    table.add_argument("term")
    figure=cmd.add_parser("figure",help="Measure two pixel segments in one calibrated reference view")
    figure.add_argument("source",type=Path,help="Local reference figure inspected at its original pixel size")
    figure.add_argument("--a",type=float,nargs=4,required=True,metavar=("X1","Y1","X2","Y2"))
    figure.add_argument("--b",type=float,nargs=4,required=True,metavar=("X1","Y1","X2","Y2"))
    args=parser.parse_args()
    if args.mode=="figure":
        data=args.source.read_bytes()
        distances=[math.dist(p[:2],p[2:]) for p in (args.a,args.b)]
        if not all(math.isfinite(n) and n>0 for n in distances):parser.error("Both spans need distinct finite endpoints")
        print(json.dumps({"sha256":hashlib.sha256(data).hexdigest(),"segments":[args.a,args.b],
                          "numerator":distances[0],"denominator":distances[1],"ratio":distances[0]/distances[1],"unit":"px"},indent=2))
        return
    uri=urlsplit(args.source)
    if uri.scheme in ("http","https"):
        req=Request(args.source,headers={"User-Agent":"Asset3D reference reader"})
        with urlopen(req,timeout=20) as r:
            data=r.read(24*1024*1024+1)
            if len(data)>24*1024*1024:parser.error("Use a relevant page or excerpt of this source")
    else:data=Path(args.source).read_bytes()
    if data.startswith(b'%PDF'):
        if shutil.which('pdftotext'):
            result=subprocess.run(['pdftotext','-layout','-','-'],input=data,capture_output=True,check=True)
            content=result.stdout.decode('utf8',errors='replace')
        else:
            try:
                from pypdf import PdfReader
                content='\n'.join(page.extract_text() or '' for page in PdfReader(io.BytesIO(data)).pages)
            except ImportError:
                if not Path('/System/Library/Frameworks/PDFKit.framework').exists() or not shutil.which('swift'):
                    parser.error("Read the PDF with the host document tool or install pypdf or pdftotext")
                with tempfile.NamedTemporaryFile(suffix='.pdf') as file:
                    file.write(data);file.flush()
                    script='import PDFKit; if let d=PDFDocument(url:URL(fileURLWithPath:CommandLine.arguments[1])){ for i in 0..<d.pageCount { print(d.page(at:i)?.string ?? "") } }'
                    result=subprocess.run(['swift','-e',script,file.name],capture_output=True,text=True,check=True,timeout=60)
                    content=result.stdout
    elif re.search(br'<(?:html|body|table|!doctype html)',data[:32768],re.I):
        parser_html=VisibleText();parser_html.feed(data.decode('utf8',errors='replace'));content=''.join(parser_html.text)
    else:content=data.decode('utf8',errors='replace')
    lines=[' '.join(line.split()) for line in content.splitlines() if line.strip()]
    matches=[{"line":i+1,"context":lines[max(0,i-2):i+3]} for i,line in enumerate(lines) if args.term.casefold() in line.casefold()]
    method="literal"
    if not matches:
        words=set(re.findall(r'[\w-]{3,}',args.term.casefold()))-{'the','and','from','with','for','dimensions','specifications'}
        tokens=[set(re.findall(r'[\w-]{2,}',line.casefold())) for line in lines]
        ranked=sorted(((len(words & row),i) for i,row in enumerate(tokens) if words & row),reverse=True)
        if ranked:
            best=ranked[0][0]
            matches=[{"line":i+1,"context":lines[max(0,i-2):i+3]} for count,i in ranked[:8] if count==best]
            method="matched source terms"
    if not matches:parser.error("No matching text. Inspect the original figure, PDF page or user-supplied drawing.")
    print(json.dumps({"source":args.source,"sha256":hashlib.sha256(data).hexdigest(),"method":method,"matches":matches[:8]},indent=2,ensure_ascii=False))


if __name__=="__main__":
    main()
