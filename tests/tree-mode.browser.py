"""Browser regression for the tree mode against the built plugin, without a live SiYuan workspace.

From the repository root after building:
  browser run -c "dist = Path('$PWD/dist'); exec(Path('$PWD/tests/tree-mode.browser.py').read_text())"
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
  const alpha = doc('alpha', 'Alpha', '/alpha.sy', 31);
  const beta = doc('beta', 'Beta', '/beta.sy', 1);
  const deep = doc('deep', 'Deep', '/alpha/deep.sy', 2);
  const lists = {
    'nb2:/': [doc('other', 'Other notebook doc', '/other.sy', 0)],
    '/': [...leaves('head', '/', 40), alpha, beta, ...leaves('tail', '/', 40)],
    [alpha.path]: [deep, ...leaves('a', '/alpha/', 30)],
    [deep.path]: [doc('deepLeaf', 'Deep leaf', '/alpha/deep/deepLeaf.sy', 0), doc('deepOther', 'Deep other', '/alpha/deep/deepOther.sy', 0)],
    [beta.path]: [doc('betaChild', 'Beta child', '/beta/betaChild.sy', 0)]
  };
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
    fetchPost(url, data, done) {
      if (url === '/api/filetree/listDocsByPath' && window.slowListDocs) {
        setTimeout(() => done({ code: 0, data: { files: lists[`${data.notebook}:${data.path}`] || lists[data.path] || [] } }), window.slowListDocs);
        return;
      }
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


def open_finder(page, settings):
    page.goto("about:blank")  # 每次换新窗口：打包脚本的顶层常量不能在同一窗口重复声明
    page.set_viewport_size({"width": 1400, "height": 700})
    page.set_content(STYLE)
    page.add_style_tag(path=dist / "index.css")
    page.evaluate(MOCK.replace("__SETTINGS__", json.dumps(settings)))
    page.add_script_tag(path=dist / "index.js")
    page.evaluate('mw:() => { window.finderPlugin = new window.module.exports(); window.finderPlugin.onload(); }')
    page.locator('.zj-tree-col .zj-item[data-id="alpha"]').wait_for()


def row(page, doc_id):
    return page.locator(f'.zj-tree-col .zj-item[data-id="{doc_id}"]')


def top(page, doc_id):
    return row(page, doc_id).bounding_box()["y"]


def tree_width(page):
    page.wait_for_timeout(350)  # 等分界线滑动结束
    return page.locator(".zj-tree-col").bounding_box()["width"]


def wait_preview(page, doc_id):
    page.locator(f'.zj-preview-buf--live[data-preview-id="{doc_id}"]').wait_for()


def active(page):
    return page.locator(".zj-tree-col .zj-item--active").get_attribute("data-id")


passed = []
with playwright_page() as page:
    open_finder(page, {"columnMode": "tree"})
    assert page.locator(".zj-preview").count() == 0
    row(page, "alpha").scroll_into_view_if_needed()
    base_width = tree_width(page)
    before = top(page, "alpha")
    row(page, "alpha").click()
    row(page, "deep").wait_for()
    wait_preview(page, "alpha")
    assert abs(top(page, "alpha") - before) < 1
    assert abs(tree_width(page) - base_width - 16) < 1.5
    passed.append("父文档原地展开并预览，分界右移一层")

    # 预览节点跨渲染复用；展开模式或拖动留下的内联宽度不得挤占树形栏的层级增量。
    page.evaluate("mw:() => { const p = document.querySelector('.zj-preview'); p.style.width = p.style.flexBasis = '2000px'; }")
    before = top(page, "deep")
    row(page, "deep").click()
    row(page, "deepLeaf").wait_for()
    wait_preview(page, "deep")
    assert abs(top(page, "deep") - before) < 1
    assert abs(tree_width(page) - base_width - 32) < 1.5
    assert "zj-item--selected" in row(page, "alpha").get_attribute("class")
    assert page.evaluate("mw:() => document.querySelector('.zj-preview').style.flexBasis") == ""
    passed.append("孙层同样原地展开，祖先仍标记为来处，预览不残留旧宽度")

    row(page, "deepLeaf").click()
    wait_preview(page, "deepLeaf")
    assert abs(tree_width(page) - base_width - 32) < 1.5
    passed.append("叶子只切换预览，宽度不变")

    guides = page.evaluate("""mw:() => Object.fromEntries(["alpha", "deep", "deepLeaf", "deepOther", "a00"].map((id) =>
      [id, document.querySelector(`.zj-tree-col .zj-item[data-id="${id}"]`).style.getPropertyValue("--zj-path-guides")]))""")
    assert "7.5px" in guides["deep"] and "23.5px" not in guides["deep"], guides
    assert "23.5px" in guides["deepLeaf"] and "7.5px" not in guides["deepLeaf"], guides
    assert guides["alpha"] == guides["deepOther"] == guides["a00"] == "", guides
    passed.append("当前路径的层级竖线着色，到下一层路径行为止")

    # 自动收起：点 Alpha 下方的 Beta，上方 31 行收起，靠滚动把 Beta 留在原处。
    row(page, "beta").scroll_into_view_if_needed()
    before = top(page, "beta")
    row(page, "beta").click()
    row(page, "betaChild").wait_for()
    wait_preview(page, "beta")
    assert row(page, "deep").count() == 0
    assert abs(top(page, "beta") - before) < 1, (before, top(page, "beta"))
    assert abs(tree_width(page) - base_width - 16) < 1.5
    passed.append("自动收起同级分支，被点的行不跳，分界随层级回退")

    page.locator('.zj-tree-col .zj-item[data-id="beta"] .zj-tree-toggle').click()
    page.wait_for_function('() => !document.querySelector(\'.zj-tree-col .zj-item[data-id="betaChild"]\')')
    assert active(page) == "beta"
    wait_preview(page, "beta")
    page.locator('.zj-tree-col .zj-item[data-id="beta"] .zj-tree-toggle').click()
    row(page, "betaChild").wait_for()
    passed.append("箭头只展开收起，不改变选中与预览")

    page.locator(".zj").press("ArrowDown")
    page.wait_for_function('() => document.querySelector(".zj-tree-col .zj-item--active")?.dataset.id === "tail00"')
    assert row(page, "betaChild").count() == 0
    page.locator(".zj").press("ArrowUp")
    page.wait_for_function('() => document.querySelector(".zj-tree-col .zj-item--active")?.dataset.id === "beta"')
    row(page, "betaChild").wait_for()
    page.locator(".zj").press("ArrowRight")
    page.wait_for_function('() => document.querySelector(".zj-tree-col .zj-item--active")?.dataset.id === "betaChild"')
    page.locator(".zj").press("ArrowLeft")
    page.wait_for_function('() => document.querySelector(".zj-tree-col .zj-item--active")?.dataset.id === "beta"')
    passed.append("方向键：上下在同级移动，左右进出层级")

    open_finder(page, {"columnMode": "tree", "autoCollapseSiblings": False})
    row(page, "alpha").click()
    row(page, "deep").wait_for()
    row(page, "beta").click()
    row(page, "betaChild").wait_for()
    assert row(page, "deep").count() == 1
    assert active(page) == "beta"
    passed.append("关闭自动收起时各分支保持展开")

    # 后台刷新逐层重读展开分支期间收起的分支，不得被刷新结果重新展开。
    # 每次读子文档延迟 500ms：根列表 0–500，当前文档子级 500–1000，展开分支 1000–1500。
    page.evaluate("mw:() => { window.slowListDocs = 500; [...window.finderPlugin.apps][0].refreshSoft(); }")
    page.wait_for_timeout(1200)
    page.locator('.zj-tree-col .zj-item[data-id="alpha"] .zj-tree-toggle').click()
    page.wait_for_function('() => !document.querySelector(\'.zj-tree-col .zj-item[data-id="deep"]\')')
    page.wait_for_timeout(1500)
    assert row(page, "deep").count() == 0 and row(page, "betaChild").count() == 1
    page.evaluate("mw:() => { window.slowListDocs = 0; }")
    passed.append("后台刷新不覆盖读取期间的展开收起")

    page.locator('.zj-nbcell[data-nb-id="nb2"]').click()
    row(page, "other").wait_for()
    page.locator('.zj-nbcell[data-nb-id="nb"]').click()
    row(page, "betaChild").wait_for()
    passed.append("关闭自动收起时，切换笔记本再回来仍保留原有展开")

    open_finder(page, {"columnMode": "single"})
    assert page.locator(".zj-tree-col").count() == 1
    passed.append("旧聚焦模式设置迁移为树形模式")

print("PASS:", "；".join(passed))
