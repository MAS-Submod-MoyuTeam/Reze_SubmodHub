import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ZIP_AS_SUBMOD_TOOL_ID,
  listToolboxTools,
  registerToolboxTool,
  resetToolboxTools,
} from './registry';

/**
 * 注册表是工具箱唯一的扩展点：新工具只注册描述，不动导航、不动 App。
 * 因此这里钉住三件事——出厂状态、重复 id 会被拒、reset 能还原。
 */
test('registry: the factory build ships the zip-as-submod tool as available', () => {
  resetToolboxTools();

  const tools = listToolboxTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0].id, ZIP_AS_SUBMOD_TOOL_ID);
  assert.equal(tools[0].status, 'available');
  assert.equal(tools[0].titleKey, 'toolbox.zipAsSubmod.title');
  assert.equal(tools[0].descriptionKey, 'toolbox.zipAsSubmod.description');
});

test('registry: registering a tool appends it without disturbing the factory ones', () => {
  resetToolboxTools();

  registerToolboxTool({
    id: 'sample_tool',
    status: 'reserved',
    titleKey: 'toolbox.sampleTool.title',
    descriptionKey: 'toolbox.sampleTool.description',
  });

  const ids = listToolboxTools().map((tool) => tool.id);
  assert.deepEqual(ids, [ZIP_AS_SUBMOD_TOOL_ID, 'sample_tool']);

  resetToolboxTools();
});

test('registry: a duplicated id is rejected instead of silently shadowing an entry', () => {
  resetToolboxTools();

  assert.throws(
    () =>
      registerToolboxTool({
        id: ZIP_AS_SUBMOD_TOOL_ID,
        status: 'reserved',
        titleKey: 'toolbox.duplicated.title',
        descriptionKey: 'toolbox.duplicated.description',
      }),
    /toolbox_tool_duplicated:zip_as_submod/,
  );
});

test('registry: callers cannot mutate the registry through the returned list', () => {
  resetToolboxTools();

  const snapshot = listToolboxTools();
  snapshot.push({
    id: 'injected',
    status: 'reserved',
    titleKey: 'toolbox.injected.title',
    descriptionKey: 'toolbox.injected.description',
  });

  assert.equal(listToolboxTools().some((tool) => tool.id === 'injected'), false);
});

test('registry: reset drops everything that was added at runtime', () => {
  resetToolboxTools();
  registerToolboxTool({
    id: 'temporary',
    status: 'reserved',
    titleKey: 'toolbox.temporary.title',
    descriptionKey: 'toolbox.temporary.description',
  });

  resetToolboxTools();

  assert.deepEqual(
    listToolboxTools().map((tool) => tool.id),
    [ZIP_AS_SUBMOD_TOOL_ID],
  );
});
