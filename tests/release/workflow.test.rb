require 'minitest/autorun'
require 'yaml'

class ReleaseWorkflowTest < Minitest::Test
  def test_only_main_builds_attested_release_artifacts
    workflow = YAML.load_file(File.expand_path('../../.github/workflows/release.yml', __dir__))
    jobs = workflow.fetch('jobs')

    assert_equal %w[main], workflow.fetch('on').fetch('push').fetch('branches')
    assert_equal %w[push workflow_dispatch], workflow.fetch('on').keys
    assert_equal({}, workflow.fetch('permissions'))
    assert_equal({ 'group' => 'sovereign-release-promotion', 'cancel-in-progress' => false }, workflow.fetch('concurrency'))

    build = jobs.fetch('build')
    assert_equal({ 'contents' => 'read', 'id-token' => 'write', 'attestations' => 'write' }, build.fetch('permissions'))
    assert_match(/refs\/heads\/main/, build.fetch('if'))

    steps = build.fetch('steps')
    package_step = steps.find { |s| s['id'] == 'package' }
    refute_nil package_step
    assert_equal '1', package_step.fetch('env').fetch('SOVEREIGN_RELEASE_QUALIFY')

    attest_step = steps.find { |s| s['uses']&.start_with?('actions/attest-build-provenance@') }
    refute_nil attest_step

    # Plan B removes unprovisionable Org-tier self-hosted runner-group jobs
    refute jobs.key?('deployment-config')
    refute jobs.key?('stage')
    refute jobs.key?('production')
  end
end
