.. _configure_your_project:

配置项目
========

:link_to_translation:`en:[English]`

前往菜单栏 ``查看`` > ``命令面板`` 并输入 ``ESP-IDF：设置乐鑫设备目标``，选择目标设备（如 esp32、esp32s2 等）。

如果使用的是已连接的 ESP-IDF 开发板，扩展会根据已连接的开发板自动选择 OpenOCD 配置。否则，可前往 ``查看`` > ``命令面板`` 并输入 ``ESP-IDF：选择 OpenOCD 开发板配置``，手动选择 OpenOCD 配置。

选择已连接的开发板时，扩展还会存储该开发板的 USB-JTAG 序列号和 USB 位置，并在启动 OpenOCD 时传递给它，这样即使连接了多个开发板，OpenOCD 也会连接到该开发板。从默认列表中选择开发板不会存储这些值。可通过 ``ESP-IDF：OpenOCD 适配器（序列号与位置）`` 命令更改或清除存储的值。如果更换开发板后 OpenOCD 启动失败，请参阅 :ref:`OpenOCD 找不到已绑定的开发板 <openocd-adapter-serial-not-found>`。

.. note::

    请查看 `根据目标芯片配置 OpenOCD <https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32/api-guides/jtag-debugging/tips-and-quirks.html#jtag-debugging-tip-openocd-configure-target>`_，为你的硬件选择合适的 OpenOCD 配置文件。

接下来请配置你的项目。前往菜单栏 ``查看`` > ``命令面板`` 并输入 ``ESP-IDF：SDK 配置编辑器``，开始调整 ESP-IDF 项目设置。

.. image:: ../../media/tutorials/basic_use/gui_menuconfig.png

完成更改后，点击 ``保存`` 并关闭此窗口。

接下来请 :ref:`构建项目 <build the project>`。

添加 ESP-IDF 组件
-----------------

`ESP 组件注册表 <https://components.espressif.com>`_ 汇集了可轻松加入项目的 ESP-IDF 组件。你可以在 Visual Studio Code 中浏览注册表、安装组件，并直接从组件示例创建新的 ESP-IDF 项目。

在 Visual Studio Code 中：

- 前往 ``查看`` > ``命令面板``。
- 输入 ``ESP-IDF: Show ESP Component Registry`` 并选择该命令，打开 ESP 组件注册表界面。

``ESP-IDF: Show ESP Component Registry`` 命令会打开一个界面，展示 `ESP 组件注册表 <https://components.espressif.com>`_。

.. image:: ../../media/tutorials/features/component-registry.png

你可以浏览各类 ESP 组件，并通过 ``Install`` 按钮将其安装到当前的 ESP-IDF 项目中。

.. image:: ../../media/tutorials/features/install-component.png

更多信息请参阅 `ESP 组件注册表文档 <https://docs.espressif.com/projects/idf-component-manager/zh_CN/latest/>`_。

使用其他 ESP 方案
-----------------

如果你在使用 ESP-Matter、ESP-RainMaker 等 ESP 方案，通常可以在 ESP 组件注册表中找到它们；既可以基于其示例创建项目，也可以将组件安装到当前的 ESP-IDF 项目中。

若要使用这些 ESP 方案的主线（main）分支，只需在项目的 ``.vscode/settings.json`` 中通过 VS Code 配置项 ``idf.customExtraVars`` 定义需要导出的环境变量。

例如，对于 `ESP-Matter <https://github.com/espressif/esp-matter>`_，需要将 ``ESP_MATTER_PATH`` 设置为本地 ESP-Matter 仓库路径：

.. code-block:: JSON

    {
        "idf.customExtraVars": {
            "ESP_MATTER_PATH": "/path/to/esp-matter"
        }
    }

也可以在 Visual Studio Code 的「设置」界面中完成：

- 前往 ``查看`` > ``命令面板``。
- 输入 ``Preferences: Open Settings (UI)`` 并选择该命令打开设置界面。选择 ``工作区`` 标签以编辑当前工作区（你的 ESP-IDF 项目）的设置，或选择 ``用户`` 标签以编辑所有 VS Code 实例的通用设置。
- 搜索 ``idf custom extra vars`` 或 ``idf.customExtraVars``。
- 点击 ``Add Item``，添加变量名（例如 ``ESP_MATTER_PATH``）及其值（例如 ``/path/to/esp-matter``）。

C 和 C++ 代码导航及语法高亮
---------------------------

.. note::

    若按 :ref:`配置项目 <configure_your_project>` 中的说明创建项目，C 和 C++ 代码导航会自动完成配置；相关命令会生成 ``{PROJECT_DIRECTORY_PATH}/.vscode/c_cpp_properties.json`` 文件。

若想使用代码导航和 C/C++ 语法高亮，可以安装 `微软 C/C++ 扩展 <https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools>`_、`LLVM clangd 扩展 <https://marketplace.visualstudio.com/items?itemName=llvm-vs-code-extensions.vscode-clangd>`_，或其他你偏好的扩展。

通常 C/C++ 语言扩展依赖位于项目构建目录中的 ``compile_commands.json`` 文件。可使用 ``ESP-IDF：运行 idf.py reconfigure 任务`` 生成该文件。

对于 `LLVM clangd 扩展 <https://marketplace.visualstudio.com/items?itemName=llvm-vs-code-extensions.vscode-clangd>`_，可使用 ``ESP-IDF: Configure project for ESP-Clang`` 命令配置该扩展。
该命令会在已配置的 ESP-IDF 环境中查找 ``esp-clang``，并结合 ``idf.buildPath`` 指定的构建目录，在 ``.vscode/settings.json`` 中设置 clangd 的路径与参数，同时在项目根目录下创建 ``.clangd`` 配置文件。

``.vscode/settings.json`` 的配置结果示例如下：

.. code-block:: JSON

    {
        "clangd.path": "/Users/user/.espressif/tools/esp-clang/esp-21.1.3_20260408/esp-clang/bin/clangd",
        "clangd.arguments": [
            "--background-index",
            "--query-driver=**",
            "--compile-commands-dir=/path/to/esp-idf-project/build"
        ]
    }

若 ``idf.currentSetup`` 指向的 ESP-IDF 包含 ``tools/clangd-config.yaml``，且 clangd 可执行文件接受 ``--custom-config-file``，扩展会追加该参数，其值为该文件的完整路径。该文件用于去掉会让 clangd 报告无效 AST 的工具链参数，对项目目录之外的源文件同样生效。文件不存在，或 clangd 不接受该参数时，不会添加它。其余 clangd 设置仍会写入。未设置 ``idf.currentSetup`` 时，若设置了 ``idf.customExtraVars.IDF_PATH`` 则使用该路径，否则使用当前窗口已加载的 ESP-IDF。

对于新建项目，在项目根目录下生成的 ``.clangd`` 文件内容如下：

.. code-block:: yaml

    CompileFlags:
      Remove: [-m*, -f*]
      BuiltinHeaders: QueryDriver

.. note::

    扩展仅在创建新项目时生成 ``.clangd`` 配置文件。对于已有项目，原有的 ``.clangd`` 文件会被保留且不会自动覆盖。为解决工具链内置头文件解析错误（例如在 ESP-IDF 6.1 及更新工具链中出现的缺失标准头文件问题），请手动在项目根目录的 ``.clangd`` 文件的 ``CompileFlags`` 下添加 ``BuiltinHeaders: QueryDriver``。


对于 `微软 C/C++ 扩展 <https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools>`_，配置文件位于 ``{PROJECT_DIRECTORY_PATH}/.vscode/c_cpp_properties.json``。可通过 ``ESP-IDF: New Project`` 创建项目生成该文件，或在已有 ESP-IDF 项目中使用 ``ESP-IDF: Add VS Code Configuration Folder`` 命令生成。

文件结构示例如下：

.. code-block:: JSON

  {
    "configurations": [
      {
        "name": "ESP-IDF",
        "compilerPath": "",
        "compileCommands": "${config:idf.buildPath}/compile_commands.json",
        "intelliSenseMode": "gcc-x86",
        "includePath": [
          "${workspaceFolder}/**"
        ],
        "browse": {
          "path": [
            "${workspaceFolder}"
          ],
          "limitSymbolsToIncludedHeaders": true
        }
      }
    ],
    "version": 4
  }

``compilerPath`` 有意留空。这样微软 C/C++ 扩展会从 ESP-IDF 写入构建目录的 ``compile_commands.json`` 中获取每个源文件使用的编译器和编译参数，使 IntelliSense 与实际构建保持一致，并能正确解析 ``stddef.h`` 等工具链头文件。因此，IntelliSense 会在首次构建或运行 ``ESP-IDF: Run idf.py reconfigure Task`` 之后变得准确。不建议将 ``compilerPath`` 设置为工具链路径，这会覆盖 ``compile_commands.json`` 中的编译器；``ESP-IDF: Set Espressif Device Target`` 会清除此类设置。

当你使用 ``ESP-IDF: Add VS Code Configuration Folder``、选择项目配置预设或修改 ``idf.buildPath`` 时，``compileCommands`` 会被替换为解析后的构建目录，从而始终指向当前配置的 ``compile_commands.json``。
