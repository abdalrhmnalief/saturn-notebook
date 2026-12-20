#!/usr/bin/env python3
"""Build assets/packages.json with REAL download sizes.

Reads the bundled pyodide-lock.json, walks each curated package's dependency
tree, and asks the CDN (HEAD request) for the exact byte size of every wheel
that Pyodide will fetch. The app shows these numbers before any download.
"""
import json
import subprocess
import sys

PYODIDE_VERSION = "0.29.5"
CDN = f"https://cdn.jsdelivr.net/pyodide/v{PYODIDE_VERSION}/full/"

# name -> (import name, Arabic description)
CURATED = [
    ("numpy", "numpy",
     "أساس الحسابات الرقمية والمصفوفات. أول مكتبة هتحتاجها في أي شغل بيانات أو ذكاء اصطناعي."),
    ("pandas", "pandas",
     "تحليل وتنظيف البيانات في جداول (DataFrame): قراءة CSV، فلترة، تجميع، وتصدير. قلب شغل الـ Data Cleaning."),
    ("matplotlib", "matplotlib",
     "رسم بياني: خطوط، أعمدة، وتوزيعات. الرسومات بتظهر تحت الخلية على طول زي Jupyter."),
    ("scipy", "scipy",
     "حسابات علمية وإحصاء متقدم فوق numpy: توزيعات، تكامل، وتحسين (optimization)."),
    ("scikit-learn", "sklearn",
     "تعلم آلي جاهز: تصنيف، انحدار، وتجميع، مع أدوات تقييم النماذج. بوابتك العملية للـ ML."),
    ("sympy", "sympy",
     "رياضيات رمزية: تفاضل وتكامل وحل معادلات بالرموز، ممتازة للمذاكرة والتحقق من الحلول."),
    ("pillow", "PIL",
     "فتح وتعديل الصور: تغيير الحجم، القص، والفلاتر. مفيدة قبل أي مشروع رؤية حاسوب."),
    ("beautifulsoup4", "bs4",
     "تحليل صفحات HTML واستخراج البيانات منها (Web Scraping تعليمي)."),
    ("networkx", "networkx",
     "الرسوم الشبكية (Graphs): عقد وحواف وخوارزميات أقصر طريق، وبتترسم مع matplotlib."),
    ("sqlite3", "sqlite3",
     "قواعد بيانات SQLite محلية: جداول واستعلامات SQL من غير سيرفر."),
]


def head_size(file_name: str) -> int:
    # The CDN sends no Content-Length on HEAD, so measure a real download
    # (plain, uncompressed: a conservative upper bound on data cost).
    out = subprocess.run(
        ["curl", "-s", "-o", "/dev/null", "-w", "%{size_download}",
         CDN + file_name],
        capture_output=True, text=True, timeout=300, check=True).stdout
    return int(out.strip())


def main() -> int:
    lock = json.load(open("assets/pyodide/pyodide-lock.json"))
    pkgs = lock["packages"]
    size_cache = {}

    def size_of(name: str) -> int:
        fn = pkgs[name]["file_name"]
        if fn not in size_cache:
            size_cache[fn] = head_size(fn)
            print(f"  {fn}: {size_cache[fn]:,} bytes", file=sys.stderr)
        return size_cache[fn]

    def dep_tree(name: str, seen=None):
        seen = seen or set()
        for dep in pkgs[name].get("depends", []):
            if dep in pkgs and dep not in seen:
                seen.add(dep)
                dep_tree(dep, seen)
        return seen

    catalog = []
    for name, import_name, desc in CURATED:
        if name not in pkgs:
            print(f"SKIP {name}: not in lock file", file=sys.stderr)
            continue
        deps = sorted(dep_tree(name))
        files = [pkgs[name]["file_name"]] + [pkgs[d]["file_name"] for d in deps]
        own = size_of(name)
        dep_entries = [{"name": d, "bytes": size_of(d)} for d in deps]
        total = own + sum(d["bytes"] for d in dep_entries)
        catalog.append({
            "name": name,
            "importName": import_name,
            "version": pkgs[name]["version"],
            "desc": desc,
            "bytes": own,
            "deps": dep_entries,
            "totalBytes": total,
            "files": files,
        })
        print(f"{name}: own={own:,} total={total:,} deps={deps}",
              file=sys.stderr)

    with open("assets/packages.json", "w", encoding="utf-8") as f:
        json.dump(catalog, f, ensure_ascii=False, indent=1)
    print(f"wrote assets/packages.json ({len(catalog)} packages)",
          file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
