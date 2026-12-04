'use strict';
const version=require('../package.json').version;
module.exports=Object.freeze({version,displayVersion:version,frontendRevision:'4.9.2-ui18',requiredMigration:'245_v492_reopen_returned_preparation.sql'});
