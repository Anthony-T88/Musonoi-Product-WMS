'use strict';
const version=require('../package.json').version;
module.exports=Object.freeze({version,displayVersion:version,frontendRevision:'4.9.1-ui3',requiredMigration:'234_v491_return_to_prepared.sql'});
