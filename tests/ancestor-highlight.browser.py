"""Browser regression against the built plugin, without a live SiYuan workspace.

From the repository root after building:
  browser run -c "dist = Path('$PWD/dist'); exec(Path('$PWD/tests/ancestor-highlight.browser.py').read_text())"
"""

with playwright_page() as page:
    page.set_content('''<style>
      :root {
        --b3-theme-background: white;
        --b3-theme-on-background: #222;
        --b3-theme-primary: #2673d8;
        --b3-theme-primary-lightest: rgba(38, 115, 216, .2);
        --b3-border-radius: 6px;
      }
      html, body, main { height: 100%; margin: 0; }
    </style><main></main>''')
    page.add_style_tag(path=dist / "index.css")
    page.evaluate('''mw:() => {
      const doc = (id, title, path, subFileCount) => ({
        id, name: title + '.sy', path, subFileCount, icon: '', ctime: 0, mtime: 0
      });
      const parent = doc('parent', 'Parent', '/parent.sy', 2);
      const branch = doc('branch', 'Branch', '/parent/branch.sy', 1);
      const lists = {
        '/': [parent, doc('sibling', 'Sibling', '/sibling.sy', 0)],
        [parent.path]: [branch, doc('other', 'Other', '/parent/other.sy', 0)],
        [branch.path]: [doc('leaf', 'Leaf', '/parent/branch/leaf.sy', 0)]
      };
      window.module = { exports: {} };
      window.require = () => ({
        Plugin: class {
          name = 'siyuan-finder-plugin';
          eventBus = { on() {} };
          loadData() { return { settings: { autoOpen: false } }; }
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
          const endpoints = {
            '/api/notebook/lsNotebooks': { notebooks: [{ id: 'nb', name: 'Notebook', icon: '' }] },
            '/api/filetree/listDocsByPath': { files: lists[data.path] },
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
    }''')
    page.add_script_tag(path=dist / "index.js")
    page.evaluate('mw:() => new window.module.exports().onload()')

    def row(doc_id):
        return page.locator(f'.zj-item[data-id="{doc_id}"]')

    def background_alpha(locator):
        return locator.evaluate('''el => {
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.fillStyle = getComputedStyle(el).backgroundColor;
          ctx.fillRect(0, 0, 1, 1);
          return ctx.getImageData(0, 0, 1, 1).data[3];
        }''')

    row("parent").click()
    row("branch").click()
    row("leaf").wait_for()
    page.locator('.zj-preview-buf--live[data-preview-id="branch"]').wait_for()
    page.mouse.move(5, 5)  # hover should not be responsible for the highlight
    assert "zj-item--selected" in row("parent").get_attribute("class")
    assert "zj-item--active" in row("branch").get_attribute("class")
    assert 0 < background_alpha(row("parent")) < background_alpha(row("branch"))
    assert background_alpha(row("sibling")) == 0

    row("leaf").click()
    page.locator('.zj-preview-buf--live[data-preview-id="leaf"]').wait_for()
    assert background_alpha(row("branch")) == background_alpha(row("parent")) > 0
    row("sibling").click()
    assert background_alpha(row("parent")) == 0
    print("PASS: ancestors stay highlighted, current preview is distinct, old path clears")
