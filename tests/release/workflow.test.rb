require 'minitest/autorun'
require 'yaml'

class ReleaseWorkflowTest < Minitest::Test
  def test_only_protected_main_can_reach_production
    workflow = YAML.load_file(File.expand_path('../../.github/workflows/release.yml', __dir__))
    jobs = workflow.fetch('jobs')
    assert_equal %w[main refactor/personal-finance-ts-debloat], workflow.fetch('on').fetch('push').fetch('branches')
    assert_equal %w[push workflow_dispatch], workflow.fetch('on').keys
    assert_equal({}, workflow.fetch('permissions'))
    assert_match(/refs\/heads\/refactor\/personal-finance-ts-debloat/, jobs.fetch('build').fetch('if'))
    assert_equal 'github.ref_protected', jobs.fetch('deployment-config').fetch('if')
    assert_equal 'ct100-mock', jobs.fetch('stage').fetch('environment')
    assert_equal 'github.ref == \'refs/heads/main\' && github.ref_protected', jobs.fetch('production').fetch('if')
    assert_equal %w[build stage], jobs.fetch('production').fetch('needs')
    assert_equal 'ct114-production', jobs.fetch('production').fetch('environment')
    refute_equal jobs.fetch('stage').fetch('runs-on'), jobs.fetch('production').fetch('runs-on')
    assert_equal({ 'group' => 'sovereign-release-promotion', 'cancel-in-progress' => false }, workflow.fetch('concurrency'))
  end
end
