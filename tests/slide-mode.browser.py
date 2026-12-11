"""Browser regression for the Yazi (slide) mode against the built plugin, without a live SiYuan workspace.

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
  const alpha = doc('alpha', 'Alpha', '/alpha.sy', 9);
  const longdoc = doc('20261211000000-longdoc', 'Long', '/alpha/20261211000000-longdoc.sy', 0);
  const outlined = doc('20261211000000-outline', 'Outlined', '/alpha/20261211000000-outline.sy', 0);
  const blocks = {
    [outlined.id]: [
      { id: 'h1', type: 'h', subType: 'h1', content: '第一章' },
      { id: 'p1', type: 'p' },
      { id: 'h11', type: 'h', subType: 'h2', content: '第一节' },
      { id: 'h2', type: 'h', subType: 'h1', content: '第二章' }
    ],
    [longdoc.id]: Array.from({ length: 60 }, (_, i) => ({ id: `lh${i}`, type: 'h', subType: 'h2', content: `第${i + 1}节` }))
  };
  const backlinks = Array.from({ length: 25 }, (_, i) => ({ id: `bl${i}`, name: `Backlink ${i}`, hPath: '' }));
  const beta = doc('beta', 'Beta', '/beta.sy', 1);
  const deep = doc('deep', 'Deep', '/alpha/deep.sy', 2);
  const lists = {
    'nb2:/': [doc('other', 'Other notebook doc', '/other.sy', 0)],
    '/': [alpha, beta, ...leaves('root', '/', 12)],
    [alpha.path]: [deep, ...leaves('a', '/alpha/', 6), outlined, longdoc],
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
        '/api/block/getChildBlocks': blocks[data.id] || [],
        '/api/ref/getBacklink2': data.id === longdoc.id ? { backlinks, linkRefsCount: 25, mentionsCount: 0 } : {},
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


def ratio_of(widths):
    unit = widths[0] / 2
    return [round(width / unit, 1) for width in widths]


def settings_ratio(page):
    return page.evaluate("mw:() => [...window.finderPlugin.apps][0].store.data.settings.slideRatio")


passed = []
with playwright_page() as page:
    open_finder(page, {"columnMode": "slide"})
    assert page.locator(".zj-slide-col").count() == 3
    assert page.locator(".zj-slide-col--parent .zj-slide-root").inner_text().strip() == "工作空间"
    assert page.locator(".zj-slide-col--current .zj-nbcell--current").count() == 1
    assert page.locator(".zj-preview.zj-preview--empty").count() == 1
    base = geometry(page)
    assert all(abs(a - b) <= 0.1 for a, b in zip(ratio_of([w for _, w in base]), [2, 3, 3, 8])), base
    passed.append("笔记本层：左栏为工作空间、中栏笔记本高亮、右栏一级文档；四栏按 2:3:3:8 分配")

    item(page, "child", "alpha").click()
    wait_active(page, "alpha")
    item(page, "child", "deep").wait_for()
    wait_preview(page, "alpha")
    assert page.locator(".zj-slide-col--parent .zj-nbcell--active").count() == 1
    assert page.locator(".zj-slide-col--parent .zj-nbcell--current").count() == 0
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
    page.locator(".zj-slide-col--child.zj-slide-doc .zj-slide-doc-info .zj-preview-info").wait_for()
    assert child.locator(".zj-item").count() == 0 and child.locator(".zj-slide-doc-outline").count() == 0
    assert child.locator("[data-role=add]").count() == 1 and child.locator("[data-role=sort]").count() == 0
    assert page.locator(".zj-preview > .zj-preview-info").count() == 0
    assert geometry(page) == base
    passed.append("无标题的叶子文档：第三栏显示文档信息并保留新建入口，预览不再带信息区，版面不变")

    item(page, "current", "20261211000000-outline").click()
    wait_active(page, "20261211000000-outline")
    page.locator(".zj-slide-doc-outline .zj-heading-item").nth(2).wait_for()
    assert page.locator(".zj-slide-doc-outline .zj-heading-item").count() == 3
    page.locator(".zj-slide-doc .zj-meta-row").first.wait_for()
    small = page.evaluate("""mw:() => {
      const info = document.querySelector('.zj-slide-doc-info');
      return [info.getBoundingClientRect().height, info.scrollHeight, document.querySelector('.zj-slide-doc-body').getBoundingClientRect().height];
    }""")
    assert abs(small[0] - small[1]) < 2 and small[0] < small[2] * 0.3, small
    assert geometry(page) == base
    press(page, "l")
    page.locator('.zj-heading-item--active[data-heading-id="h1"]').wait_for()
    page.locator(".zj-preview.zj-preview--heading").wait_for()
    press(page, "j")
    page.locator('.zj-heading-item--active[data-heading-id="h11"]').wait_for()
    press(page, "h")
    page.wait_for_function("() => !document.querySelector('.zj-heading-item--active') && !document.querySelector('.zj-preview--heading')")
    assert active(page) == "20261211000000-outline"
    press(page, "l")
    page.locator('.zj-heading-item--active[data-heading-id="h11"]').wait_for()
    press(page, "h")
    page.wait_for_function("() => !document.querySelector('.zj-heading-item--active')")
    passed.append("有标题的叶子文档：第三栏显示大纲与信息；l 进入大纲、j/k 移动并限定预览、h 退回，再进入回到上次的标题")

    # 长大纲不得挤压信息区：信息按内容收缩，最多占一半；拖动分界改变上限，双击恢复。
    item(page, "current", "20261211000000-longdoc").click()
    wait_active(page, "20261211000000-longdoc")
    page.locator(".zj-slide-doc .zj-backlink").nth(24).wait_for()
    page.wait_for_timeout(200)
    info_box = lambda: page.evaluate("""mw:() => {
      const body = document.querySelector('.zj-slide-doc-body').getBoundingClientRect().height;
      const info = document.querySelector('.zj-slide-doc-info');
      return { body, height: info.getBoundingClientRect().height, natural: info.scrollHeight };
    }""")
    box = info_box()
    assert box["natural"] > box["body"] * 0.85, box
    assert abs(box["height"] - box["body"] * 0.5) < 3, box
    handle = page.locator(".zj-slide-doc-resizer").bounding_box()
    hx, hy = handle["x"] + handle["width"] / 2, handle["y"] + handle["height"] / 2
    page.mouse.move(hx, hy)
    page.mouse.down()
    page.mouse.move(hx, hy - 40)
    page.mouse.move(hx, hy - 80)
    page.mouse.up()
    page.wait_for_timeout(100)
    grown = info_box()
    assert abs(grown["height"] - box["height"] - 80) < 4, (box, grown)
    share = page.evaluate("mw:() => [...window.finderPlugin.apps][0].store.data.state.slideInfoShare")
    assert abs(share - grown["height"] / grown["body"]) < 0.01, share
    page.locator(".zj-slide-doc-resizer").dblclick()
    page.wait_for_timeout(100)
    assert abs(info_box()["height"] - box["body"] * 0.5) < 3
    assert page.evaluate("mw:() => [...window.finderPlugin.apps][0].store.data.state.slideInfoShare") is None
    passed.append("长大纲不挤压信息区；大纲与信息的分界可拖动并记忆，双击恢复默认")

    item(page, "current", "20261211000000-outline").click()
    wait_active(page, "20261211000000-outline")
    page.wait_for_timeout(600)

    item(page, "current", "deep").click()
    wait_active(page, "deep")
    item(page, "child", "deepLeaf").wait_for()
    assert page.locator(".zj-slide-doc").count() == 0
    page.locator(".zj-preview > .zj-preview-info").wait_for(state="attached")
    assert "zj-preview--info-moved" not in page.locator(".zj-preview").get_attribute("class")
    page.wait_for_timeout(600)
    press(page, "ArrowDown")
    wait_active(page, "a00")

    press(page, "ArrowLeft")
    wait_active(page, "alpha")
    press(page, "ArrowRight")
    wait_active(page, "a00")
    passed.append("左右进出后回到上次停留的子项，而非第一项")

    press(page, "ArrowLeft")
    wait_active(page, "alpha")
    press(page, "ArrowLeft")
    page.locator(".zj-slide-col--current .zj-nbcell--current").wait_for()
    assert page.locator(".zj-slide-col--parent .zj-slide-root").count() == 1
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
    assert page.locator(".zj-slide-col--parent .zj-slide-root").inner_text().strip() == "文档标签"
    assert page.locator(".zj-slide-col--child.zj-slide-blank").count() == 1
    assert geometry(page) == base
    passed.append("标签浏览沿用三栏，标签栏居中，左栏为文档标签")

    # 方向键不必先点面板：访达所在窗口是思源的聚焦面板时接管，侧栏等其他面板聚焦时不接管。
    open_finder(page, {"columnMode": "slide"})
    item(page, "child", "alpha").click()
    wait_active(page, "alpha")
    page.evaluate("""mw:() => {
      const main = document.querySelector('main');
      const wnd = document.createElement('div');
      wnd.className = 'layout__wnd';
      wnd.style.height = '100%';
      main.before(wnd);
      wnd.appendChild(main);
      document.activeElement.blur();
    }""")
    page.keyboard.press("ArrowDown")
    page.wait_for_timeout(200)
    assert active(page) == "alpha"
    page.evaluate("mw:() => document.querySelector('.layout__wnd').classList.add('layout__wnd--active')")
    page.keyboard.press("ArrowDown")
    wait_active(page, "beta")
    page.evaluate("mw:() => document.activeElement.blur()")
    page.keyboard.press("ArrowRight")
    wait_active(page, "betaChild")
    passed.append("方向键：所在窗口聚焦时无需先点面板，其他面板聚焦时不接管")

    page.keyboard.press("h")
    wait_active(page, "beta")
    page.keyboard.press("k")
    wait_active(page, "alpha")
    page.keyboard.press("l")
    wait_active(page, "deep")
    page.keyboard.press("j")
    wait_active(page, "a00")
    page.keyboard.press("Enter")
    page.wait_for_timeout(100)
    assert page.evaluate("mw:() => window.opened") == ["a00"], page.evaluate("mw:() => window.opened")
    passed.append("h/j/k/l 与方向键一致，回车打开当前文档")

    # 拖动分界线改写比例：当前级与下一级之间右移 60px。
    handle = page.locator(".zj-col-resizer").nth(1).bounding_box()
    x, y = handle["x"] + handle["width"] / 2, handle["y"] + 200
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 30, y)
    page.mouse.move(x + 60, y)
    page.mouse.up()
    page.wait_for_timeout(100)
    ratio = settings_ratio(page)
    assert ratio[0] == 2 and ratio[3] == 8 and ratio[1] > 3 and ratio[2] < 3 and abs(ratio[1] + ratio[2] - 6) < 0.15, ratio
    widths = [w for _, w in geometry(page)]
    assert all(abs(a - b) <= 0.15 for a, b in zip(ratio_of(widths), ratio)), (widths, ratio)
    page.locator(".zj-col-resizer").nth(1).dblclick()
    assert settings_ratio(page) == [2, 3, 3, 8]
    passed.append("拖动分界线改写四栏比例，双击恢复默认")

print("PASS:", "；".join(passed))
