Pod::Spec.new do |s|
  s.name = 'InfRelay'
  s.version = '0.1.0'
  s.summary = 'Local inf.codes relay client'
  s.license = { :type => 'MIT' }
  s.author = 'inf.codes'
  s.homepage = 'https://inf.codes'
  s.source = { :git => 'https://github.com/inf-codes/inf.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.{h,swift}'
  s.vendored_libraries = 'libinf_codes_mobile.a'
  s.frameworks = 'Security', 'SystemConfiguration', 'WebKit'
  options = { 'DEFINES_MODULE' => 'YES' }
  # The default bar layout guide is available in the iOS 27.2 SDK and above.
  sdk = Pod::Executable.execute_command('xcrun', %w[--sdk iphoneos --show-sdk-version]).strip
  if Gem::Version.new(sdk) >= Gem::Version.new('27.2')
    options['SWIFT_ACTIVE_COMPILATION_CONDITIONS'] = '$(inherited) INF_VERTICAL_BAR'
  end
  s.pod_target_xcconfig = options
end
