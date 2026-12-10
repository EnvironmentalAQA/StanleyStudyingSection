"""Serve the hub and every built study site on one local origin, laid out like GitHub Pages
(http://localhost:8810/<Repo>/ ...), so the shared account script and sign-in work across sites
exactly as they do on environmentalaqa.github.io.

    python tools/serve_pages.py [port]      (default 8810; Firebase allows "localhost" by default)
"""
import functools, http.server, os, sys

DL = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))   # ...\Downloads
REPOS = {
    "StanleyStudyingSection": "stanley-studying-section",
    "EnvironmentalScience": "envsci-papers/site", "TMUA": "tmua-papers/site", "OCRChemistry": "ocr-chem-papers/site",
    "AQABiology": "aqa-bio-papers/site", "EdexcelMaths": "edexcel-maths-papers/site", "AQAPhysics": "aqa-physics-papers/site",
    "EdexcelFurtherMaths": "edexcel-further-maths-papers/site", "EdexcelGeography": "edexcel-geography-papers/site",
    "AQAPsychology": "aqa-psychology-papers/site", "EdexcelSpanish": "edexcel-spanish-papers/site",
    "EdexcelPolitics": "edexcel-politics-papers/site", "OCRPE": "ocr-pe-papers/site", "TARA": "tara-papers",
    "EdexcelEnglishLiterature": "edexcel-english-lit-papers/site", "OCRHistory": "ocr-history-papers/site",
    "OCRAncientHistory": "ocr-ancient-history-papers/site",
    "EdexcelEconomics": "edexcel-economics-papers/site",
    "EdexcelBusiness": "edexcel-business-papers/site",
    "AQACoreMaths": "aqa-core-maths-papers/site",
    "EdexcelFrench": "edexcel-french-papers/site",
    "EdexcelChinese": "edexcel-chinese-papers/site",
    "EdexcelMusic": "edexcel-music-papers/site",
    "AQAComputerScience": "aqa-computer-science-papers/site",
    "AQAProductDesign": "aqa-product-design-papers/site",
    "AQADrama": "aqa-drama-papers/site",
}


class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def translate_path(self, path):
        path = path.split("?", 1)[0].split("#", 1)[0]
        parts = [p for p in path.split("/") if p]
        if parts and parts[0] in REPOS:
            root = os.path.join(DL, *REPOS[parts[0]].split("/"))
            return os.path.join(root, *parts[1:])
        return os.path.join(DL, "stanley-studying-section", "__none__")

    def do_GET(self):
        p = self.path.split("?", 1)[0]
        if p == "/":
            self.send_response(302); self.send_header("Location", "/StanleyStudyingSection/"); self.end_headers(); return
        seg = [x for x in p.split("/") if x]
        if len(seg) == 1 and seg[0] in REPOS and not p.endswith("/"):
            self.send_response(301); self.send_header("Location", p + "/"); self.end_headers(); return
        return super().do_GET()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8810
    print(f"http://localhost:{port}/StanleyStudyingSection/")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
