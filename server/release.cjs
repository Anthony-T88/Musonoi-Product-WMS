'use strict';
const version=require('../package.json').version;
module.exports=Object.freeze({version,displayVersion:version,frontendRevision:'4.9.2-ui19',requiredMigration:'246_v492_restore_prepared_after_loading_release.sql'});
