"""Browser regression for the slide (three-column) mode against the built plugin, without a live SiYuan workspace.

From the repository root after building:
  browser run -c "dist = Path('$PWD/dist'); exec(Path('$PWD/tests/slide-mode.browser.py').read_text())"
"""

import json

MOCK = '''mw:() => {
  const settings = __SETTINGS__;
  const doc = (id, title, path, subFileCount) => ({
    id, name: title + '.sy', path, subFileCount, icon: '', ctime: 0, mtime: 0
  });
  const leaves = (prefix, parentPath, count) => Array.from({ length: count }, (_, i) => {
    const id = `${prefix}${String(i).padStart(2, '0')}`;
    return doc(id, id, `${parentPath}${id}.sy`, 0);
  });
  const alpha = doc('alpha', 'Alpha', '/alpha.sy', 7);
  const beta = doc('beta', 'Beta', '/beta.sy', 1);
  const deep = doc('deep', 'Deep', '/alpha/deep.sy', 2);
  const lists = {
    'nb2:/': [doc('other', 'Other notebook doc', '/other.sy', 0)],
    '/': [alpha, beta, ...leaves('root', '/', 12)],
    [alpha.path]: [deep, ...leaves('a', '/alpha/', 6)],
    [deep.path]: [doc('deepLeaf', 'Deep leaf', '/alpha/deep/deepLeaf.sy', 0), doc('deepOther', 'Deep other', '/alpha/deep/deepOther.sy', 0)],
    [beta.path]: [doc('betaChild', 'Beta child', '/beta/betaChild.sy', 0)]
  };
  window.opened = [];
  window.module = { exports: {} };
  window.require = () => ({
    Plugin: class {
      name = 'siyuan-finder-plugin';
      eventBus = { on() {} };
      loadData() { return { settings: { autoOpen: false, ...settings } }; }
      saveData() {}
      addIcons() {}
      addTopBar() {}
      addCommand() {}
      getOpenedTab() { return {}; }
      addTab({ init }) {
        init.call({ element: document.querySelector('main'), tab: { headElement: document.createElement('div') } });
      }
    },
    openTab({ doc }) { window.opened.push(doc.id); },
    fetchPost(url, data, done) {
      const endpoints = {
        '/api/notebook/lsNotebooks': { notebooks: [{ id: 'nb', name: 'Notebook', icon: '' }, { id: 'nb2', name: 'Second', icon: '' }] },
        '/api/filetree/listDocsByPath': { files: lists[`${data.notebook}:${data.path}`] || lists[data.path] || [] },
        '/api/block/getDocInfo': { ial: {} },
        '/api/ref/getBacklink2': {},
        '/api/system/getConf': {},
        '/api/graph/getLocalGraph': {}
      };
      queueMicrotask(() => done({ code: 0, data: endpoints[url] ?? [] }));
    },
    Protyle: class {
      constructor(app, host, options) {
        host.dataset.previewId = options.blockId;
        queueMicrotask(options.after);
      }
      destroy() {}
    }
  });
}'''

STYLE = '''<style>
  :root {
    --b3-theme-background: white;
    --b3-theme-on-background: #222;
    --b3-theme-on-surface-light: #777;
    --b3-theme-primary: #2673d8;
    --b3-theme-primary-lightest: rgba(38, 115, 216, .2);
    --b3-border-radius: 6px;
  }
  html, body, main { height: 100%; margin: 0; }
</style><main></main>'''

ROLES = ["parent", "current", "child"]


def open_finder(page, settings):
    page.goto("about:blank")  # 每次换新窗口：打包脚本的顶层常量不能在同一窗口重复声明
    page.set_viewport_size({"width": 1400, "height": 700})
    page.set_content(STYLE)
    page.add_style_tag(path=dist / "index.css")
    page.evaluate(MOCK.replace("__SETTINGS__", json.dumps(settings)))
    page.add_script_tag(path=dist / "index.js")
    page.evaluate('mw:() => { window.finderPlugin = new window.module.exports(); window.finderPlugin.onload(); }')
    item(page, "child", "alpha").wait_for()


def item(page, role, doc_id):
    return page.locator(f'.zj-slide-col--{role} .zj-item[data-id="{doc_id}"]')


def active(page):
    return page.evaluate('mw:() => document.querySelector(".zj-slide-col--current .zj-item--active")?.dataset.id ?? null')


def wait_active(page, doc_id):
    page.wait_for_function(f'() => document.querySelector(".zj-slide-col--current .zj-item--active")?.dataset.id === "{doc_id}"')


def wait_preview(page, doc_id):
    page.locator(f'.zj-preview-buf--live[data-preview-id="{doc_id}"]').wait_for()


def geometry(page):
    return page.evaluate('''mw:() => [".zj-slide-col--parent", ".zj-slide-col--current", ".zj-slide-col--child", ".zj-preview"]
      .map((selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; })''')


def press(page, key):
    page.locator(".zj").press(key)


passed = []
with playwright_page() as page:
    open_finder(page, {"columnMode": "slide"})
    assert page.locator(".zj-slide-col").count() == 3
    assert page.locator(".zj-slide-col--parent.zj-slide-blank").count() == 1
    assert page.locator(".zj-slide-col--current .zj-nbcell--active").count() == 1
    assert page.locator(".zj-preview.zj-preview--empty").count() == 1
    base = geometry(page)
    passed.append("笔记本层：左栏留空、中栏笔记本、右栏一级文档，空预览占位")

    item(page, "child", "alpha").click()
    wait_active(page, "alpha")
    item(page, "child", "deep").wait_for()
    wait_preview(page, "alpha")
    assert page.locator(".zj-slide-col--parent .zj-nbcell--active").count() == 1
    assert geometry(page) == base, (geometry(page), base)
    passed.append("点右栏进入：三栏左移一格，栏宽与预览位置不变")

    page.wait_for_timeout(600)  # 同一位置 500ms 内的第二击按双击处理；这里模拟两次独立单击
    item(page, "child", "deep").click()
    wait_active(page, "deep")
    item(page, "child", "deepLeaf").wait_for()
    assert "zj-item--selected" in item(page, "parent", "alpha").get_attribute("class")
    assert geometry(page) == base
    passed.append("再深一层：左栏高亮来处 Alpha，版面不变")

    press(page, "ArrowDown")
    wait_active(page, "a00")
    wait_preview(page, "a00")
    child = page.locator(".zj-slide-col--child")
    assert child.locator(".zj-item").count() == 0 and child.locator(".zj-empty").count() == 0
    assert child.locator("[data-role=add]").count() == 1
    assert geometry(page) == base
    passed.append("叶子文档：右栏空白只留新建入口，版面不变")

    press(page, "ArrowLeft")
    wait_active(page, "alpha")
    press(page, "ArrowRight")
    wait_active(page, "a00")
    passed.append("左右进出后回到上次停留的子项，而非第一项")

    press(page, "ArrowLeft")
    wait_active(page, "alpha")
    press(page, "ArrowLeft")
    page.locator(".zj-slide-col--current .zj-nbcell--active").wait_for()
    assert page.locator(".zj-slide-col--parent.zj-slide-blank").count() == 1
    press(page, "ArrowRight")
    wait_active(page, "alpha")
    assert geometry(page) == base
    passed.append("退到笔记本层再进入，回到原来的一级文档")

    # 双击右栏条目：第一击进入使三栏平移，第二击落在滑进来的孙层上，仍须打开第一击的文档。
    item(page, "child", "deep").dblclick()
    wait_active(page, "deep")
    page.wait_for_timeout(200)
    assert page.evaluate("mw:() => window.opened") == ["deep"], page.evaluate("mw:() => window.opened")
    assert active(page) == "deep"
    passed.append("双击右栏条目打开该文档，第二击不误入孙层")

    item(page, "parent", "beta").click()
    wait_active(page, "beta")
    item(page, "child", "betaChild").wait_for()
    assert page.locator(".zj-slide-col--parent .zj-nbcell--active").count() == 1
    assert geometry(page) == base
    passed.append("点左栏条目：三栏右移到该层")

    page.locator(".zj-slide-col--parent .zj-nbcell[data-nb-id='nb2']").click()
    item(page, "child", "other").wait_for()
    assert page.locator(".zj-slide-col--current .zj-nbcell--active[data-nb-id='nb2']").count() == 1
    assert geometry(page) == base
    passed.append("点左栏笔记本：退到笔记本层并换到该笔记本")

    page.locator(".zj").press("t")
    page.locator(".zj-slide-col--current.zj-tag-col").wait_for()
    assert page.locator(".zj-slide-col--parent.zj-slide-blank").count() == 1
    assert page.locator(".zj-slide-col--child.zj-slide-blank").count() == 1
    assert geometry(page) == base
    passed.append("标签浏览沿用三栏，标签栏居中")

print("PASS:", "；".join(passed))
