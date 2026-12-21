ESP Board Manager
=================

:link_to_translation:`en:[English]`

此扩展会为当前工程运行 `ESP Board Manager <https://docs.espressif.com/projects/esp-board-manager/zh_CN/latest/index.html>`_ 命令。开发板支持来自 `espressif/esp_board_manager <https://components.espressif.com/components/espressif/esp_board_manager>`_ 组件。``esp-bmgr-assist`` 辅助包使 ``idf.py bmgr`` 可在 ESP-IDF Python 环境中使用。开发板代码仍由该组件生成，详见 `esp-bmgr-assist 指南 <https://docs.espressif.com/projects/esp-board-manager/zh_CN/latest/tools/esp-bmgr-assist.html>`_。

默认扫描路径之外的目录可通过 ``idf.py bmgr -c`` 加入。请参阅 `开发板源目录与扫描路径 <https://docs.espressif.com/projects/esp-board-manager/zh_CN/latest/programming-guide/board-path-priority.html>`_。

Board Manager 要求
------------------

``esp-bmgr-assist`` 必须安装在此扩展所使用的 ESP-IDF Python 环境中。**ESP-IDF：列出 ESP Board Manager 开发板**、**ESP-IDF：选择 ESP Board Manager 开发板并生成代码** 和 **ESP-IDF：清理 ESP Board Manager 生成的代码** 只检查该包。若未安装，扩展会显示警告并提供 **配置工程**，该操作会运行 **ESP-IDF：为当前 ESP-IDF 工程配置 ESP Board Manager**。

工程如何提供 esp_board_manager
------------------------------

工程不需要在 ``main/idf_component.yml`` 中直接写明 ``espressif/esp_board_manager``。满足以下任一条件时，``idf.py bmgr`` 会发现该组件：

- 存在本地组件目录 ``components/esp_board_manager``、``components/espressif__esp_board_manager`` 或 ``managed_components/espressif__esp_board_manager``。
- 工程根目录、``main/`` 下，或 ``components/<name>/`` 下一层的 ``idf_component.yml`` 或 ``idf_component.yaml`` 依赖 ``espressif/esp_board_manager`` 或 ``esp_board_manager``。版本、``override_path`` 或 ``path`` 条目都算。
- ``dependencies.lock`` 包含直接或传递的 ``espressif/esp_board_manager`` 或 ``esp_board_manager`` 条目。

尚未解析的传递依赖留给 ``idf.py bmgr`` 下载。若工程未使用 ``esp_board_manager``，``idf.py bmgr`` 会报错并退出。

命令
----

打开命令面板并运行相应命令。每条命令都作用于当前选中的工作区文件夹。

配置工程
~~~~~~~~

**ESP-IDF：为当前 ESP-IDF 工程配置 ESP Board Manager** 会在缺少 ``esp-bmgr-assist`` 时，用 ``pip`` 将其安装到 ESP-IDF Python 环境中。仅当工程尚未按上文所述提供该组件时，才会通过 ``idf.py add-dependency`` 把 ``espressif/esp_board_manager`` 添加到 ``main`` 组件。若辅助包已安装且组件已提供，该命令会提示工程已经配置完成。

列出开发板
~~~~~~~~~~

**ESP-IDF：列出 ESP Board Manager 开发板** 会运行 ``idf.py bmgr -l``，并在 **ESP-IDF** 输出通道中打印列表，消息标签为 **ESP Board Manager**。当 **idf.boardManagerCustomBoardPaths** 不为空时，这些目录会作为 ``idf.py bmgr -c path1;path2`` 传入。

选择开发板并生成代码
~~~~~~~~~~~~~~~~~~~~

**ESP-IDF：选择 ESP Board Manager 开发板并生成代码** 会先列出开发板，再请你选择一块。每一项显示为 ``[index] name``，并带有来源。同名开发板出现在多个来源中时，传给 ``idf.py bmgr -b`` 的值是 ``source/name``。当自定义根目录的末级名称相同时，选择会传入开发板目录路径，而不是 ``source/name``。若来源仍然无法区分，则可以传入开发板索引。若列表中没有开发板，可以手动输入开发板名称或索引。

随后该命令会使用与列表相同的 ``-c`` 路径运行 ``idf.py bmgr -b``。生成的源文件写入 ``components/gen_bmgr_codes``。切换开发板会清除 ``sdkconfig``。

选择自定义开发板路径
~~~~~~~~~~~~~~~~~~~~

**ESP-IDF：选择 ESP Board Manager 自定义开发板路径** 会把额外的开发板目录写入当前工作区文件夹的 **idf.boardManagerCustomBoardPaths**。可以选择一个或多个文件夹。若已经设置了路径，该命令会提供 **选择文件夹** 和 **清除**。取消文件夹对话框不会更改该设置。

列出和选择会把这些目录作为同一个 ``-c`` 参数传入，路径之间以 ``;`` 分隔。**ESP-IDF：清理 ESP Board Manager 生成的代码** 不会传入 ``-c``。可用于工程的 ``boards/`` 文件夹，或默认扫描路径之外的其他开发板集合。

清理生成的代码
~~~~~~~~~~~~~~

**ESP-IDF：清理 ESP Board Manager 生成的代码** 会请求确认，然后运行 ``idf.py bmgr -x``。这会删除 ``components/gen_bmgr_codes`` 下生成的源文件，并移除 ``board_manager.defaults``。

设置
----

**idf.boardManagerCustomBoardPaths** 是资源作用域的字符串数组（默认：``[]``）。每一项是默认扫描路径之外的一个开发板目录。列出或选择开发板时，扩展会用 ``;`` 连接这些项，并传给 ``idf.py bmgr -c``。可通过 **ESP-IDF：选择 ESP Board Manager 自定义开发板路径** 设置，也可在 ``settings.json`` 中编辑：

.. code-block:: json

    "idf.boardManagerCustomBoardPaths": [
        "${workspaceFolder}/boards",
        "/path/to/custom/boards"
    ]

Board Manager 使用方法
----------------------

1. 当未安装 ``esp-bmgr-assist``，或工程尚未提供 ``esp_board_manager`` 时，运行 **ESP-IDF：为当前 ESP-IDF 工程配置 ESP Board Manager**。
2. 当开发板位于默认扫描路径之外时，运行 **ESP-IDF：选择 ESP Board Manager 自定义开发板路径**，或设置 **idf.boardManagerCustomBoardPaths**。
3. 运行 **ESP-IDF：列出 ESP Board Manager 开发板**，并在 **ESP-IDF** 输出通道的 **ESP Board Manager** 标签下确认该开发板出现。
4. 运行 **ESP-IDF：选择 ESP Board Manager 开发板并生成代码**，然后选择开发板。
5. 按通常方式构建工程。
