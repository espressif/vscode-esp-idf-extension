.. _build the project:

构建项目
========

:link_to_translation:`en:[English]`

1.  构建项目：前往菜单栏 ``查看`` > ``命令面板`` 并输入 ``ESP-IDF：构建项目``，点击该命令开始构建项目。

2.  一个新的终端自动开启并显示构建输出。通知栏中会出现 "Building project" 的信息，构建完成后则会显示 "Building done"。

    .. image:: ../../media/tutorials/basic_use/build.png

    .. note::

        如果你不想自动查看输出，可以修改 ``idf.notificationMode`` 设置。请查看 :ref:`ESP-IDF 设置 <settings>`，了解如何修改此配置。

    构建命令运行 ``idf.py build``，由它调用 CMake 配置并用 Ninja 编译。额外的 CMake 缓存项（包括 ``SDKCONFIG`` 和 ``SDKCONFIG_DEFAULTS``）写在 **idf.cmakeDefines** 中。在 ESP-IDF 6.1 及更高版本中，``idf.buildJobs`` 是环境变量 ``IDF_PY_BUILD_JOBS``；``idf.py`` 不接受 ``-j``。当所选预设的 ``ninjaArgs`` 指定了正的作业数时，该数量会覆盖 ``idf.buildJobs: 0`` 并由构建应用。否则，``0`` 表示由 ``idf.py`` 自行决定。遗留的 ``idf.ninjaArgs`` 若包含 ``-j``，仅在 ESP-IDF 6.1 及更高版本中仍会应用；在更早的版本中，构建会发出警告且不转发作业数。

3.  完成应用程序构建后，终端中将执行二进制文件大小分析任务，并显示分析结果。可以在 ``settings.json`` 中通过 ``idf.enableSizeTaskAfterBuildTask`` 配置项启用或禁用此分析任务。

    .. image:: ../../media/tutorials/basic_use/size_terminal.png

ESP-IDF 构建输出中会提示如何解决构建错误，这些提示可以通过 :ref:`提示查看器 <hints_viewer>` 显示。

接下来请 :ref:`烧录项目 <flash the device>`。
