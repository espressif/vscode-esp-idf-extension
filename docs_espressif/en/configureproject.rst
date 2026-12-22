.. _configure_your_project:

Configure Your Project
======================

:link_to_translation:`zh_CN:[中文]`

Select an Espressif target (esp32, esp32s2, etc.) by going to ``View`` > ``Command Palette`` and entering ``ESP-IDF: Set Espressif Device Target`` command.

If you are using a connected ESP-IDF development board, the OpenOCD configuration will be automatically selected based on your connected board. Otherwise, you can manually select the OpenOCD configuration by going to ``View`` > ``Command Palette`` and entering ``ESP-IDF: Select OpenOCD Board Configuration``.

When you pick a connected board, the extension also stores that board's USB-JTAG serial number and USB location and passes them to OpenOCD, so OpenOCD attaches to that board even when several boards are connected. Picking a board from the default list stores nothing. You can change or clear the stored values with ``ESP-IDF: OpenOCD Adapter (Serial & Location)``. If OpenOCD fails to start after you swap boards, see :ref:`OpenOCD cannot find the pinned board <openocd-adapter-serial-not-found>`.

.. note::

    Please refer to `Configuration of OpenOCD for Specific Target <https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-guides/jtag-debugging/tips-and-quirks.html#jtag-debugging-tip-openocd-configure-target>`_ to select the appropriate OpenOCD configuration file based on your hardware.

Next, configure your project. Go to ``View`` > ``Command Palette`` and enter ``ESP-IDF: SDK Configuration Editor`` to adjust ESP-IDF project settings.

.. image:: ../../media/tutorials/basic_use/gui_menuconfig.png

After making changes, click ``save`` and close the window.

Next, proceed to :ref:`Build Your project <build the project>`.

Adding ESP-IDF Components
-------------------------

The `ESP Component Registry <https://components.espressif.com>`_ is a collection of ESP-IDF components that can be easily added to your project. You can browse the registry, install components and create new ESP-IDF projects from component examples directly from Visual Studio Code.

In Visual Studio Code:

- Navigate to ``View`` > ``Command Palette``.
- Type ``ESP-IDF: Show ESP Component Registry`` and select the command to open the ESP Component Registry UI.

The ``ESP-IDF: Show ESP Component Registry`` command launches a UI showing the `ESP Component Registry <https://components.espressif.com>`_.

.. image:: ../../media/tutorials/features/component-registry.png

You can browse various ESP components and install them in your current ESP-IDF project using the ``Install`` button.

.. image:: ../../media/tutorials/features/install-component.png

For more information, refer to `ESP Component Registry Documentation <https://docs.espressif.com/projects/idf-component-manager/en/latest/>`_.

Using other ESP solutions
----------------------------

If you are working with ESP solutions such as ESP-Matter or ESP-RainMaker, chances are you will find them in the ESP Component Registry and you can either create projects from their examples or install the component in your current ESP-IDF project.

In case you want to use the main branch of these ESP solutions, you just need to define the exported environment variables in your project's ``.vscode/settings.json`` file using the ``idf.customExtraVars`` VS Code configuration setting.

For example, for `ESP-Matter <https://github.com/espressif/esp-matter>`_ you need to define the ``ESP_MATTER_PATH`` variable with the path to your local ESP-Matter repository:

.. code-block:: JSON

    {
        "idf.customExtraVars": {
            "ESP_MATTER_PATH": "/path/to/esp-matter"
        }
    }

or you can do it from the Settings UI of Visual Studio Code:

- Navigate to ``View`` > ``Command Palette``.
- Type ``Preferences: Open Settings (UI)`` and select the command to open the Settings UI. Select the ``Workspace`` tab to edit the settings for the current workspace (your ESP-IDF project) or ``User`` tab to edit the settings for all VS Code instances.
- Search for ``idf custom extra vars`` or ``idf.customExtraVars``.
- Click on ``Add Item`` and add the variable name (e.g., ``ESP_MATTER_PATH``) and its value (e.g., ``/path/to/esp-matter``).

C and C++ Code Navigation and Syntax Highlighting
-------------------------------------------------

.. note::

    C and C++ code navigation is automatically configured if you create the project as described in :ref:`Configure Your Project <configure_your_project>`. Those commands generate the ``{PROJECT_DIRECTORY_PATH}/.vscode/c_cpp_properties.json`` file.

For code navigation and C/C++ syntax highlighting, you can use `Microsoft C/C++ extension <https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools>`_, `LLVM clangd extension <https://marketplace.visualstudio.com/items?itemName=llvm-vs-code-extensions.vscode-clangd>`_, or any other preferred extension.

Usually C/C++ language extensions rely on a file called ``compile_commands.json``, which is located in your project build directory. You can generate this file using the ``ESP-IDF: Run idf.py reconfigure task``.

For `LLVM clangd extension <https://marketplace.visualstudio.com/items?itemName=llvm-vs-code-extensions.vscode-clangd>`_, the user can use the ``ESP-IDF: Configure project for ESP-Clang`` command to configure this extension.
The command searches for ``esp-clang`` in the configured ESP-IDF setup, resolves the build directory from ``idf.buildPath``, and configures the clangd path and arguments in ``.vscode/settings.json``. It also creates a project-level ``.clangd`` configuration file.

The resulting ``.vscode/settings.json`` configuration looks like this:

.. code-block:: JSON

    {
        "clangd.path": "/Users/user/.espressif/tools/esp-clang/esp-21.1.3_20260408/esp-clang/bin/clangd",
        "clangd.arguments": [
            "--background-index",
            "--query-driver=**",
            "--compile-commands-dir=/path/to/esp-idf-project/build"
        ]
    }

When ``idf.currentSetup`` points at an ESP-IDF that contains ``tools/clangd-config.yaml``, and the clangd binary accepts ``--custom-config-file``, the extension appends that argument with the full path to the file. The file drops toolchain flags that make clangd report an invalid AST, including for sources outside the project. The argument is left out when the file is absent or clangd does not accept it. The other clangd settings are still written. If ``idf.currentSetup`` is unset, ``idf.customExtraVars.IDF_PATH`` is used when it is set. Otherwise the setup loaded in the window is used.

For newly created projects, the generated ``.clangd`` file in the project root contains:

.. code-block:: yaml

    CompileFlags:
      Remove: [-m*, -f*]
      BuiltinHeaders: QueryDriver

.. note::

    The extension generates the ``.clangd`` configuration file only when creating a new project. If you have an existing project, the existing ``.clangd`` file is preserved and will not be overwritten automatically. To resolve built-in toolchain header errors (such as missing standard headers with ESP-IDF 6.1 and newer toolchains), manually add ``BuiltinHeaders: QueryDriver`` to your project's ``.clangd`` file under ``CompileFlags``.


For `Microsoft C/C++ extension <https://marketplace.visualstudio.com/items?itemName=ms-vscode.cpptools>`_, a configuration file is located at ``{PROJECT_DIRECTORY_PATH}/.vscode/c_cpp_properties.json``. This file can be generated by creating a project using ``ESP-IDF: New Project`` or by using the ``ESP-IDF: Add VS Code Configuration Folder`` command on an existing ESP-IDF project.

The file structure is as follows:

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

``compilerPath`` is left empty on purpose. The Microsoft C/C++ extension then takes the compiler and the compile flags for each source file from ``compile_commands.json``, which ESP-IDF writes to the build directory, so IntelliSense matches the actual build and resolves toolchain headers such as ``stddef.h``. Because of this, IntelliSense becomes accurate after the first build or after running ``ESP-IDF: Run idf.py reconfigure Task``. Setting ``compilerPath`` to a toolchain path overrides the compiler from ``compile_commands.json`` and is not recommended; ``ESP-IDF: Set Espressif Device Target`` clears such a value.

``compileCommands`` is replaced with the resolved build directory when you use ``ESP-IDF: Add VS Code Configuration Folder``, select a project configuration preset, or change ``idf.buildPath``, so it keeps pointing at the ``compile_commands.json`` of the active configuration.
