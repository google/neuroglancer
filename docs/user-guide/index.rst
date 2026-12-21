User Guide
==========

This section describes how to use the neuroglancer viewer interactively —
how to navigate volumetric data, work with layers, and create annotations.

Topics
------

- :doc:`navigation` — moving, rotating, and zooming the data views.
- :doc:`annotations` — creating and editing annotations, and linking them
  to segmentation layers.
- :doc:`annotation_shaders` — writing custom GLSL shader code to drive
  the visual appearance of annotations from their properties.
- :doc:`voxel_annotation` — painting, erasing and flood filling voxels of
  image and segmentation layers.
- :doc:`segmentation_shaders` — writing custom GLSL shader code to color
  segmentation layers from segment ids and segment properties.

.. toctree::
   :hidden:

   navigation
   annotations
   annotation_shaders
   voxel_annotation
   segmentation_shaders

Checking a Graphene split with Find Path
----------------------------------------

When a split affects the Graphene **Find Path** anchors, Neuroglancer keeps
the original source and target and automatically checks which segment now
contains each one. If they are still connected, the path is redrawn. If no
path is found, or if the anchors are now in separate segments, a status
message reports that outcome.

Use **Submit** or press :kbd:`Enter` in the Find Path tool to retry with the
same anchors.
