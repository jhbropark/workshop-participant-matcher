#!/usr/bin/env python3
"""Deterministic webzine checks plus optional spelling advisory scan."""
from __future__ import annotations
argparse=__import__("argparse")
html=__import__("html")
re=__import__("re")
HTMLParser=__import__("html.parser",fromlist=["HTMLParser"]).HTMLParser
Path=__import__("pathlib",fromlist=["Path"]).Path

BLOCK_TAGS={"address","article","aside","blockquote","br","dd","div","figcaption","figure","footer","h1","h2","h3","header","li","main","p","section","title"}
class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True); self.parts=[]; self.skip_depth=0
    def handle_starttag(self,tag,attrs):
        if tag in {"script","style","noscript"}: self.skip_depth+=1
        if self.skip_depth==0 and tag in BLOCK_TAGS: self.parts.append("\n")
    def handle_endtag(self,tag):
        if tag in {"script","style","noscript"} and self.skip_depth: self.skip_depth-=1
        if self.skip_depth==0 and tag in BLOCK_TAGS: self.parts.append("\n")
    def handle_data(self,data):
        if self.skip_depth==0: self.parts.append(data)
def extract_text(source):
    parser=VisibleText(); parser.feed(source); text=html.unescape("".join(parser.parts))
    return re.sub(r"[ \t]+"," ",re.sub(r"\n{3,}","\n\n",text)).strip()
RULES=(("모의면접","모의 면접"),("사용하는 툴","사용하는 도구"),("2026.12.21","2026. 12. 21"),("포트폴리오 리뷰 데이","포트폴리오 리뷰 중심으로"))
def write_report(path,content):
    path.parent.mkdir(parents=True,exist_ok=True); path.write_text(content,encoding="utf-8")
def run_hanspell(text,report):
    try: spell_checker=__import__("hanspell.spell_checker",fromlist=["spell_checker"]).spell_checker
    except Exception as exc: write_report(report,f"spelling service unavailable: {exc}\n"); print(f"[advisory] spelling service unavailable: {exc}"); return
    lines=["# spelling advisory report",""]
    chunks=[text[i:i+450] for i in range(0,len(text),450)]
    for index,chunk in enumerate(chunks,1):
        try:
            result=spell_checker.check(chunk); checked=getattr(result,"checked",""); errors=getattr(result,"errors",0)
            if checked and checked!=chunk: lines.extend([f"## chunk {index} (errors={errors})","","ORIGINAL",chunk,"","CHECKED",checked,""])
        except Exception as exc: lines.append(f"chunk {index}: request failed: {exc}")
    if len(lines)==2: lines.append("No differences returned.")
    write_report(report,"\n".join(lines)+"\n"); print(f"[advisory] report: {report}")
def main():
    parser=argparse.ArgumentParser(); parser.add_argument("html_file",nargs="?",default="company-networking/index.html"); parser.add_argument("--hanspell",action="store_true"); parser.add_argument("--report",default="quality/spelling-report.md"); parser.add_argument("--output-text")
    args=parser.parse_args(); source_path=Path(args.html_file); source=source_path.read_text(encoding="utf-8"); visible=extract_text(source)
    if args.output_text: write_report(Path(args.output_text),f"# {source_path.stem}\n\n{visible}\n")
    failures=[]
    for old,new in RULES:
        count=source.count(old)
        if count: failures.append(f"{old} -> {new}: {count} occurrence(s)")
    if failures: print("Korean quality gate failed:\n"+"\n".join(f"- {line}" for line in failures))
    else: print(f"Korean quality gate passed: {source_path}")
    if args.hanspell: run_hanspell(visible,Path(args.report))
    return 1 if failures else 0
if __name__=="__main__": raise SystemExit(main())
