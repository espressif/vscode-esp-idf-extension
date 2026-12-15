堆跟踪
======

:link_to_translation:`en:[English]`

堆跟踪允许跟踪分配或释放内存的代码。详情请参阅 `堆内存跟踪 <https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32/api-reference/system/heap_debug.html#heap-tracing>`_ 。另请查阅 `系统行为分析 <https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32/api-guides/app_trace.html#segger-systemview>`_，以了解 SystemView 跟踪配置。

让我们打开一个 ESP-IDF 项目。本教程将使用 ``system/sysview_tracing_heap_log`` 示例。

1.  前往菜单栏 ``查看`` > ``命令面板``。

2.  输入 ``ESP-IDF：新建项目`` ，选择该命令，然后选择要使用的 ESP-IDF 版本。

    .. note::

        如果未看到该选项，请参阅 :ref:`安装 ESP-IDF 和相关工具 <installation>` 中的设置说明。

3.  系统将弹出用于配置项目的窗口。您可以从 ESP-IDF 示例列表中选择示例。进入 ``system`` 部分并选择 ``sysview_tracing_heap_log``。页面顶部会出现 ``Create Project Using Example sysview_tracing_heap_log`` 按钮，页面下方会显示项目描述。点击 ``Create Project`` 按钮，等待项目创建完成后点击 ``Open Project``。

    .. image:: ../../../media/tutorials/heap_trace/sysview_tracing_heap_log.png

    在此示例中，项目已配置应用程序跟踪。

    .. note::

        详情请参阅 `应用层跟踪库 <https://docs.espressif.com/projects/esp-idf/zh_CN/latest/esp32/api-guides/app_trace.html>`_。

4.  按照 :ref:`构建项目 <build the project>` 中的说明配置、构建并烧录项目。

    .. note::
    
        - OpenOCD 服务器输出会显示在菜单栏 ``查看`` > ``输出`` > ``ESP-IDF`` 中。
        - 请确保已使用 ``ESP-IDF: Select OpenOCD Board Configuration`` 命令正确配置 OpenOCD 配置文件。

5.  首先，点击 `Visual Studio Code 活动栏 <https://code.visualstudio.com/docs/getstarted/userinterface>`_ 中的 ``ESP-IDF Explorer``。其次，在 ``ESP-IDF APP TRACER`` 部分，点击 ``Start Heap Trace``。这将启动该扩展的 OpenOCD 服务器并发送相应的跟踪命令以生成跟踪日志。最后，可以在 ``APP TRACE ARCHIVES`` 中查看生成的日志，名称为 ``Heap Trace Log #1``。

    每次执行 ``Start Heap Trace`` 时，都会生成一个新的跟踪并显示在归档列表中。也可以通过运行 ``ESP-IDF：应用程序跟踪`` 命令进行跟踪。

    .. image:: ../../../media/tutorials/heap_trace/start_heap_tracing.png

6.  点击 ``Heap Trace Log #1`` ，并在 ``ESP-IDF Tracing`` 报告窗口中选择 ``Heap Tracing`` 选项。点击 ``Show Report`` 按钮以加载可视化界面。

    .. image:: ../../../media/tutorials/heap_trace/heap_trace_report.png

    报告包含四个标签页：

    - ``Overview`` 按时间显示正在使用的内存。``Total memory`` 是所有上下文的总和。每个上下文都可以单独显示或隐藏：释放会计入分配该内存的上下文。拖动可平移，滚轮可缩放，图表工具栏可重置坐标轴或保存图片。点击数据点可打开其调用栈。
    - ``Details`` 列出每一次分配和释放。绿色行表示释放。橙色行表示可能的泄漏，即跟踪结束时仍未释放的分配。勾选 ``Possible leaks only`` 可隐藏其他行。``Function`` 列是调用栈最顶层的函数；地址解析完成后，还会显示对应的源文件。``Search function name`` 会保留函数名、源文件或地址包含所输入文本的行。尚未解析的栈帧显示地址，也可以按该地址查找。选择一行可打开其调用栈；对于已解析的栈帧，还可以打开对应的源代码行。
    - ``Overall Stats`` 汇总仍然占用的分配，以及跟踪期间已经释放的分配。
    - ``Totals`` 按调用栈汇总字节数和事件次数，范围由所选事件类型决定（全部、分配、释放或 IRQ 变体）。

7.  点击 ``Heap Trace Log #1`` ，并在 ``ESP-IDF System View Report`` 窗口中选择 ``SystemView Tracing`` 选项。

    .. image:: ../../../media/tutorials/heap_trace/sysview_report.png
