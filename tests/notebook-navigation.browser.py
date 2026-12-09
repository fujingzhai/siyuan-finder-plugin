"""真实思源页面回归：先安装构建，再通过已授权的 cloak 页面执行本文件。

cloak run -p siyuan-finder-test --file tests/notebook-navigation.browser.py
只在该浏览器页面模拟内核开关和插件设置，不修改思源设置或笔记内容。
"""

with playwright_page() as page:
    page.wait_for_function('window.siyuan?.ws?.app?.plugins?.find(p=>p.name==="siyuan-finder-plugin")?.apps?.size>0')
    page.evaluate('''() => {
      const p = window.siyuan.ws.app.plugins.find(p => p.name === "siyuan-finder-plugin");
      window.finderTest = [...p.apps][0];
      window.finderSavedData = structuredClone(p.store.data);
      p.store.save = () => {};
    }''')
    switch = {"enabled": True}
    passed = []

    def notebook_response(route):
        response = route.fetch()
        payload = response.json()
        if switch["enabled"] is None:
            payload["data"].pop("boxDocEnabled", None)
        else:
            payload["data"]["boxDocEnabled"] = switch["enabled"]
        route.fulfill(response=response, json=payload)

    def configure(enabled=True, mode="all", root_mode="finder", fit=True):
        switch["enabled"] = enabled
        page.evaluate('''async options => {
          const a = window.finderTest;
          Object.assign(a.store.data.settings, { columnMode: options.mode, rootMode: options.root,
            fitAllColumns: options.fit, showHeadings: true });
          a.navigationSource = "tree";
          a.chain = []; a.childLists = []; a.selectedHeadingId = null;
          a.expandedColumnLevel = options.enabled ? -1 : 0;
          a.treeOpen = new Set(); a.lastItemClick = null;
          await a.fullRefresh();
        }''', {"mode": mode, "root": root_mode, "fit": fit, "enabled": enabled})

    def state():
        return page.evaluate('''() => {
          const a = window.finderTest;
          return { enabled: a.boxDocEnabled, level: a.expandedColumnLevel,
            notebook: a.activeNotebook, preview: a.previewDocId,
            chain: a.chain.map(d => d.id), source: a.navigationSource,
            inline: a.root.querySelectorAll(".zj-notebook-col .zj-item").length,
            columns: a.root.querySelectorAll(".zj-columns .zj-col").length,
            roots: a.rootLists.get(a.activeNotebook)?.length || 0,
            count: a.rootCounts.get(a.activeNotebook) || 0 };
        }''')

    def preview(doc_id):
        page.wait_for_function('''id => window.finderTest.previewDocId === id
          && window.finderTest.protyle?.protyle?.block?.rootID === id''', arg=doc_id)

    def click_doc(doc_id):
        page.locator(f'.zj .zj-item[data-id="{doc_id}"] .zj-item-title').click()
        page.wait_for_function('id => window.finderTest.chain.at(-1)?.id === id', arg=doc_id)
        page.wait_for_function('''() => {
          const a = window.finderTest, d = a.chain.at(-1);
          return !d?.subFileCount || !!a.childLists[a.chain.length - 1];
        }''')
        preview(doc_id)

    page.route("**/api/notebook/lsNotebooks", notebook_response)
    try:
        configure()
        # 找同时有叶子和父文档的真实笔记本，避免绑定用户的标题和 ID。
        candidate = page.evaluate('''async () => {
          const a = window.finderTest;
          for (const nb of a.shownNotebooks()) {
            const r = await fetch("/api/filetree/listDocsByPath", {method: "POST",
              body: JSON.stringify({notebook: nb.id, path: "/"})}).then(r => r.json());
            const files = r.data.files;
            const leaf = files.find(d => !d.subFileCount), parent = files.find(d => d.subFileCount);
            if (leaf && parent) return {notebook: nb.id, leaf: leaf.id, parent: parent.id};
          }
        }''')
        assert candidate, "需要一个同时含叶子文档和父文档的笔记本"
        nb = candidate["notebook"]
        page.evaluate('async id => {window.finderTest.activeNotebook=id; await window.finderTest.fullRefresh()}', nb)
        s = state()
        assert s["enabled"] and s["level"] == -1 and s["columns"] == 1
        assert s["inline"] == s["roots"] == s["count"] > 0
        preview(nb)
        passed.append("开启：同栏根列表、真实正文预览、一级文档计数")
        page.locator(f'.zj .zj-nbcell[data-nb-id="{nb}"] .zj-item-title').click(button="right")
        assert page.get_by_text("笔记本排序", exact=True).is_visible()
        page.keyboard.press("Escape")
        assert page.locator('.zj-notebook-col [title^="本栏排序："]').count() == 1
        passed.append("同栏文档排序与笔记本排序入口均保留")

        click_doc(candidate["leaf"])
        assert state()["level"] == -1 and state()["columns"] == 1
        click_doc(candidate["parent"])
        assert state()["level"] == 0 and state()["columns"] == 2
        page.evaluate('async () => {await window.finderTest.fullRefresh()}')
        assert state()["chain"] == [candidate["parent"]]
        passed.append("叶子不增栏，父文档增栏，同栏展开子级，后台刷新保留选择")

        page.locator('.zj [data-crumb-level="-1"]').click()
        page.wait_for_function('() => !window.finderTest.chain.length && window.finderTest.expandedColumnLevel === -1')
        preview(nb)
        passed.append("面包屑返回笔记本文档")

        # 两次真实 pointer/click，跨首击重绘仍能打开原生编辑器页签。
        page.evaluate('() => {window.finderTest.lastItemClick=null}')
        title = f'.zj .zj-nbcell[data-nb-id="{nb}"] .zj-item-title'
        page.locator(title).click()
        page.locator(title).click()
        page.wait_for_function('''id => [...document.querySelectorAll(".layout__center .protyle")].some(e =>
          !e.closest(".zj") && e.getClientRects().length &&
          e.querySelector(`.protyle-title[data-node-id="${id}"]`))''', arg=nb)
        page.evaluate('''() => {
          const p = window.siyuan.ws.app.plugins.find(p => p.name === "siyuan-finder-plugin");
          const host = [...p.tabHosts][0]; host.tab.parent.switchTab(host.tab.headElement);
        }''')
        passed.append("笔记本双击在原生编辑器打开")

        configure(mode="all")
        page.evaluate('async id => {window.finderTest.activeNotebook=id; await window.finderTest.fullRefresh()}', nb)
        click_doc(candidate["leaf"])
        assert state()["level"] == -1 and state()["inline"] > 0
        click_doc(candidate["parent"])
        assert state()["level"] == 0
        page.locator(".zj").press("ArrowLeft")
        page.wait_for_function('() => !window.finderTest.chain.length')
        preview(nb)
        page.locator(".zj").press("ArrowRight")
        page.wait_for_function('() => window.finderTest.chain.length === 1')
        passed.append("all 模式：叶子、父文档、左右方向键")

        # 树形模式：笔记本只作容器栏，一级文档在树形栏原地展开。
        configure(mode="tree")
        page.evaluate('async id => {window.finderTest.activeNotebook=id; await window.finderTest.fullRefresh()}', nb)
        assert state()["inline"] == 0 and page.locator(".zj-tree-col").count() == 1
        preview(nb)
        click_doc(candidate["leaf"])
        click_doc(candidate["parent"])
        assert page.evaluate('id => window.finderTest.treeOpen.has(id)', candidate["parent"])
        assert page.locator(f'.zj-tree-col .zj-item[data-tree-key^="{candidate["parent"]}/"]').count() > 0
        page.locator(".zj").press("ArrowLeft")
        page.wait_for_function('() => !window.finderTest.chain.length')
        preview(nb)
        page.locator(".zj").press("ArrowRight")
        page.wait_for_function('() => window.finderTest.chain.length === 1')
        passed.append("tree 模式：笔记本文档预览、原地展开、左右方向键")

        configure(root_mode="persistentRoots")
        assert page.locator(".zj-root-pair").count() == 1
        preview(state()["notebook"])
        passed.append("常驻一级笔记保留双栏并支持笔记本预览")
        configure(fit=False)
        assert page.locator(".zj-nav-scroll .zj-notebook-col").count() == 1
        preview(state()["notebook"])
        passed.append("横向滚动布局")

        for enabled in [False, None]:
            configure(enabled=enabled)
            s = state()
            assert not s["enabled"] and s["level"] == 0 and s["columns"] == 2
            assert s["inline"] == 0 and s["preview"] is None
            click_doc(candidate["leaf"])
            assert state()["preview"] == candidate["leaf"]
            passed.append("关闭开关" if enabled is False else "旧版内核缺失开关字段")

        # 搜索仍走真实内核，关闭时过滤已有的隐藏笔记本文档。
        for enabled in [True, False]:
            configure(enabled=enabled)
            found = page.evaluate('''async () => {
              const a = window.finderTest;
              a.searchOpen = true;
              a.searchQuery = a.notebooks.find(n => n.id === a.activeNotebook).name;
              await a.runSearch();
              const found = a.searchResults.some(d => d.id === a.activeNotebook);
              a.closeSearch();
              return found;
            }''')
            assert found == enabled
        passed.append("真实标题搜索随开关显示或排除笔记本文档")

        # 关闭时仍留在普通文档，重新开启后选择链与预览应保持。
        click_doc(candidate["leaf"])
        switch["enabled"] = True
        page.evaluate('async () => {await window.finderTest.fullRefresh()}')
        assert state()["chain"] == [candidate["leaf"]]
        assert state()["level"] == -1
        page.evaluate('async () => {await window.finderTest.locateDocument(window.finderTest.notebookDocs.get(window.finderTest.activeNotebook))}')
        page.wait_for_function('() => window.finderTest.chain.length === 0 && window.finderTest.expandedColumnLevel === -1')
        preview(nb)
        passed.append("运行中切换开关、搜索定位笔记本文档")

        page.evaluate('''async id => {
          const a = window.finderTest;
          const pending = a.fullRefresh();
          const leaf = a.rootLists.get(a.activeNotebook).find(d => d.id === id);
          await a.selectItem(0, leaf, false, true);
          await pending;
        }''', candidate["leaf"])
        assert state()["chain"] == [candidate["leaf"]]
        passed.append("旧后台刷新不会覆盖较新的点击选择")

        page.evaluate('''async () => {
          const a = window.finderTest, doc = a.notebookDocs.get(a.activeNotebook);
          const item = a.buildItem({key: "tag-test", box: "", parentDoc: null, title: "tag", virtual: "tag"}, doc, 0);
          if (item.draggable) throw new Error("笔记本不得走普通文档的拖动入口");
          a.openNotebookMenu = ctx => { if (ctx.box !== doc.id || ctx.parentDoc) throw new Error("笔记本菜单上下文错误"); };
          item.dispatchEvent(new MouseEvent("contextmenu"));
          delete a.openNotebookMenu;
          a.navigationSource = "tags";
          await a.selectItem(0, doc);
        }''')
        page.wait_for_function('() => window.finderTest.navigationSource === "tree" && !window.finderTest.chain.length')
        preview(nb)
        passed.append("标签中的笔记本文档沿用笔记本管理与真实根层级")
        print(json.dumps({"passed": passed}, ensure_ascii=False))
    finally:
        page.unroute("**/api/notebook/lsNotebooks", notebook_response)
        page.evaluate('''async () => {
          const a = window.finderTest;
          a.store.data = window.finderSavedData; delete a.store.save;
          a.navigationSource = "tree"; a.chain = []; a.childLists = [];
          a.activeNotebook = a.store.data.state.lastNotebook || a.activeNotebook;
          a.expandedColumnLevel = a.minimumDocumentLevel();
          await a.fullRefresh();
          delete window.finderTest; delete window.finderSavedData;
        }''')
