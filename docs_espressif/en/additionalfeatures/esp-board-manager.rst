ESP Board Manager
=================

:link_to_translation:`zh_CN:[中文]`

The extension runs `ESP Board Manager <https://docs.espressif.com/projects/esp-board-manager/en/latest/index.html>`_ commands for the current project. Board support comes from the `espressif/esp_board_manager <https://components.espressif.com/components/espressif/esp_board_manager>`_ component. The ``esp-bmgr-assist`` helper makes ``idf.py bmgr`` available in the ESP-IDF Python environment. Generating board code is still done by the component, as described in the `esp-bmgr-assist guide <https://docs.espressif.com/projects/esp-board-manager/en/latest/tools/esp-bmgr-assist.html>`_.

Directories outside the default scan paths can be included with ``idf.py bmgr -c``. See `Board source directories and scan paths <https://docs.espressif.com/projects/esp-board-manager/en/latest/programming-guide/board-path-priority.html>`_.

Board Manager Requirements
--------------------------

``esp-bmgr-assist`` must be installed in the ESP-IDF Python environment used by the extension. **ESP-IDF: List ESP Board Manager Boards**, **ESP-IDF: Select ESP Board Manager Board and Generate Code**, and **ESP-IDF: Clean ESP Board Manager Generated Code** check only that package. If it is missing, the extension shows a warning and offers **Configure Project**, which runs **ESP-IDF: Configure Current ESP-IDF Project for ESP Board Manager**.

How a project provides esp_board_manager
-----------------------------------------

The project does not need ``espressif/esp_board_manager`` written directly in ``main/idf_component.yml``. ``idf.py bmgr`` discovers the component when any of the following is true:

- A local component directory exists at ``components/esp_board_manager``, ``components/espressif__esp_board_manager``, or ``managed_components/espressif__esp_board_manager``.
- ``idf_component.yml`` or ``idf_component.yaml`` at the project root, under ``main/``, or one level under ``components/<name>/`` depends on ``espressif/esp_board_manager`` or ``esp_board_manager``. A version, ``override_path``, or ``path`` entry counts.
- ``dependencies.lock`` contains a direct or transitive ``espressif/esp_board_manager`` or ``esp_board_manager`` entry.

A transitive dependency that has not been resolved yet is left for ``idf.py bmgr`` to download. If the project does not use ``esp_board_manager``, ``idf.py bmgr`` exits with an error.

Commands
--------

Open the Command Palette and run the command. Each command applies to the selected workspace folder.

Configure the project
~~~~~~~~~~~~~~~~~~~~~

**ESP-IDF: Configure Current ESP-IDF Project for ESP Board Manager** installs ``esp-bmgr-assist`` with ``pip`` in the ESP-IDF Python environment when it is missing. It adds ``espressif/esp_board_manager`` to the ``main`` component with ``idf.py add-dependency`` only when the project does not already provide the component, as described above. If the package is installed and the component is already provided, the command reports that the project is already configured.

List boards
~~~~~~~~~~~

**ESP-IDF: List ESP Board Manager Boards** runs ``idf.py bmgr -l`` and prints the listing in the **ESP-IDF** output channel, tagged **ESP Board Manager**. When **idf.boardManagerCustomBoardPaths** is not empty, those directories are passed as ``idf.py bmgr -c path1;path2``.

Select a board and generate code
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

**ESP-IDF: Select ESP Board Manager Board and Generate Code** lists the boards, then asks you to pick one. Each entry is shown as ``[index] name`` with its source. When the same name appears in more than one source, the value passed to ``idf.py bmgr -b`` is ``source/name``. When custom roots share a leaf name, selection passes the board directory path rather than ``source/name``. When the source is still ambiguous, it can pass the board index. If the listing contains no boards, you can type a board name or index.

The command then runs ``idf.py bmgr -b`` with the same ``-c`` paths used for the listing. Generated sources are written to ``components/gen_bmgr_codes``. Switching boards clears ``sdkconfig``.

Select custom board paths
~~~~~~~~~~~~~~~~~~~~~~~~~

**ESP-IDF: Select ESP Board Manager Custom Board Paths** stores extra board directories in **idf.boardManagerCustomBoardPaths** for the current workspace folder. Choose one or more folders. If paths are already set, the command offers **Choose Folders** and **Clear**. Canceling the folder dialog leaves the setting unchanged.

List and select pass these directories as one ``-c`` argument, separated by ``;``. **ESP-IDF: Clean ESP Board Manager Generated Code** does not pass ``-c``. Use this for a project ``boards/`` folder or any other board collection outside the default scan paths.

Clean generated code
~~~~~~~~~~~~~~~~~~~~

**ESP-IDF: Clean ESP Board Manager Generated Code** asks for confirmation, then runs ``idf.py bmgr -x``. This deletes generated sources under ``components/gen_bmgr_codes`` and removes ``board_manager.defaults``.

Setting
-------

**idf.boardManagerCustomBoardPaths** is a resource-scoped array of strings (default: ``[]``). Each entry is one board directory outside the default scan paths. The extension joins the entries with ``;`` and passes them to ``idf.py bmgr -c`` when listing or selecting a board. Set the value with **ESP-IDF: Select ESP Board Manager Custom Board Paths**, or edit it in ``settings.json``:

.. code-block:: json

    "idf.boardManagerCustomBoardPaths": [
        "${workspaceFolder}/boards",
        "/path/to/custom/boards"
    ]

Board Manager Usage
-------------------

1. Run **ESP-IDF: Configure Current ESP-IDF Project for ESP Board Manager** when ``esp-bmgr-assist`` is not installed, or when the project does not already provide ``esp_board_manager``.
2. When the board is outside the default scan paths, run **ESP-IDF: Select ESP Board Manager Custom Board Paths** or set **idf.boardManagerCustomBoardPaths**.
3. Run **ESP-IDF: List ESP Board Manager Boards** and confirm the board appears in the **ESP-IDF** output channel under the **ESP Board Manager** tag.
4. Run **ESP-IDF: Select ESP Board Manager Board and Generate Code** and choose the board.
5. Build the project as usual.
