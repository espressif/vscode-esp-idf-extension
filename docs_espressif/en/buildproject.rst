.. _build the project:

Build Your Project
==================

:link_to_translation:`zh_CN:[中文]`

1.  Build your project: Go to ``View`` > ``Command Palette``, enter ``ESP-IDF: Build your Project`` and choose the command to build the project.

2.  A new terminal will open with the build output. A notification bar will display the "Building project" message, followed by a "Building done" message when the process is complete.

    .. image:: ../../media/tutorials/basic_use/build.png

    .. note::

        There is an ``idf.notificationMode`` configuration setting if you prefer not to see the output automatically. Please refer to :ref:`ESP-IDF Settings <settings>` to learn how to modify this configuration.

    The build command runs ``idf.py build``, which configures with CMake and compiles with Ninja. Extra CMake cache entries, including ``SDKCONFIG`` and ``SDKCONFIG_DEFAULTS``, are **idf.cmakeDefines**. On ESP-IDF 6.1 and later, ``idf.buildJobs`` is the ``IDF_PY_BUILD_JOBS`` environment variable; ``idf.py`` does not accept ``-j``. When the selected preset's ``ninjaArgs`` specify a positive job count, that count overrides ``idf.buildJobs: 0`` and is applied by the build. Otherwise, ``0`` leaves the choice to ``idf.py``. Leftover ``idf.ninjaArgs`` containing ``-j`` are still applied only on ESP-IDF 6.1 and later; on older releases, the build warns and forwards no job count.

3.  After building the application, the size analysis task will run in a terminal, showing the binary size analysis results. You can enable or disable this task with ``idf.enableSizeTaskAfterBuildTask`` in the ``settings.json``.

    .. image:: ../../media/tutorials/basic_use/size_terminal.png

The ESP-IDF build output will provide hints to resolve errors, which can be viewed using the :ref:`Hints Viewer <hints_viewer>`.

Next, proceed to :ref:`Flash onto the Device <flash the device>`.
